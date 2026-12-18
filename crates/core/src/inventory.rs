//! Runs every provider and merges what they found into one inventory.

use std::collections::{HashMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::host::Host;
use crate::model::{
    Capabilities, Detection, Diagnostic, DiskEntry, Edge, Entity, Kind, Level, ProviderInfo,
    Relation, Scan, ScanRequest,
};
use crate::provider::{Provider, Registry};

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProviderReport {
    pub info: ProviderInfo,
    pub detection: Detection,
    pub capabilities: Capabilities,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KindCount {
    pub kind: Kind,
    #[ts(type = "number")]
    pub count: u64,
}

/// Everything agentropy knows after one scan.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Inventory {
    pub providers: Vec<ProviderReport>,
    pub entities: Vec<Entity>,
    pub edges: Vec<Edge>,
    pub diagnostics: Vec<Diagnostic>,
    pub disk: Vec<DiskEntry>,
    pub counts: Vec<KindCount>,
    #[ts(type = "number")]
    pub scanned_at_ms: i64,
    #[ts(type = "number")]
    pub duration_ms: u64,
    /// True while the executor refuses writes.
    pub read_only: bool,
}

/// True for an entity that its provider lists on another tool's behalf: a
/// file that is that tool's own (`AGENTS.md`), read here only in passing.
fn is_guest(entity: &Entity) -> bool {
    entity.attrs.get("guest").and_then(|guest| guest.as_bool()) == Some(true)
}

/// What one tool keeps of a project, set down under the tool's name: a
/// project several tools work in is one item, and each tool's part of it
/// has to stay tellable from the others'.
fn note_share(project: &mut Entity) {
    let share = serde_json::json!({
        "sessions": project.attrs["sessions"].as_u64().unwrap_or(0),
        "transcriptBytes": project.attrs["transcriptBytes"].as_u64().unwrap_or(0),
        "lastActivity": project.attrs["lastActivity"].clone(),
    });
    let tool = project.provider.clone();
    project.attrs["byTool"] = serde_json::json!({ tool: share });
}

/// Two tools found the same thing: one entity says so.
fn merge(existing: &mut Entity, mut incoming: Entity) {
    if existing.kind == Kind::Project {
        let tool = incoming.provider.clone();
        existing.attrs["byTool"][tool.as_str()] = incoming.attrs["byTool"][tool.as_str()].take();
        // Each tool counts its own sessions in the folder.
        existing.size_bytes += incoming.size_bytes;
        for key in ["sessions", "transcriptBytes"] {
            let sum = existing.attrs[key].as_u64().unwrap_or(0)
                + incoming.attrs[key].as_u64().unwrap_or(0);
            existing.attrs[key] = sum.into();
        }
        let later = incoming.attrs["lastActivity"].as_str();
        if later.is_some_and(|later| {
            existing.attrs["lastActivity"]
                .as_str()
                .is_none_or(|seen| seen < later)
        }) {
            existing.attrs["lastActivity"] = incoming.attrs["lastActivity"].take();
        }
        if let Some(more) = incoming.attrs["knownFrom"].as_array().cloned() {
            match existing.attrs["knownFrom"].as_array_mut() {
                Some(known) => {
                    for source in more {
                        if !known.contains(&source) {
                            known.push(source);
                        }
                    }
                }
                None => existing.attrs["knownFrom"] = more.into(),
            }
        }
    } else if is_guest(existing) && !is_guest(&incoming) {
        // The tool the file belongs to lists it; the other is one of its readers.
        std::mem::swap(existing, &mut incoming);
    }
    // A file several tools read is reported once, listing all of them.
    for consumer in incoming.consumers {
        if !existing.consumers.contains(&consumer) {
            existing.consumers.push(consumer);
        }
    }
}

/// What the providers found so far, as one.
#[derive(Default)]
struct Found {
    entities: Vec<Entity>,
    /// Where each entity is in `entities`, by its id.
    index: HashMap<String, usize>,
    edges: Vec<Edge>,
    seen_edges: HashSet<(String, String, Relation)>,
    diagnostics: Vec<Diagnostic>,
    disk: Vec<DiskEntry>,
}

impl Found {
    fn absorb(&mut self, scan: Scan) {
        for mut entity in scan.entities {
            if entity.kind == Kind::Project {
                note_share(&mut entity);
            }
            match self.index.get(&entity.id) {
                Some(&position) => merge(&mut self.entities[position], entity),
                None => {
                    self.index.insert(entity.id.clone(), self.entities.len());
                    self.entities.push(entity);
                }
            }
        }
        for edge in scan.edges {
            if self
                .seen_edges
                .insert((edge.from.clone(), edge.to.clone(), edge.rel))
            {
                self.edges.push(edge);
            }
        }
        self.diagnostics.extend(scan.diagnostics);
        self.disk.extend(scan.disk);
    }
}

/// Run `work` for every provider, each on a thread of its own: they read
/// different folders, so none waits for another. A provider that panics
/// gives `None` and does not stop the others.
fn each<R: Send>(
    providers: &[&dyn Provider],
    work: impl Fn(&dyn Provider) -> R + Sync,
) -> Vec<Option<R>> {
    let work = &work;
    std::thread::scope(|scope| {
        let running: Vec<_> = providers
            .iter()
            .map(|provider| {
                scope.spawn(move || catch_unwind(AssertUnwindSafe(|| work(*provider))).ok())
            })
            .collect();
        running
            .into_iter()
            .map(|thread| thread.join().ok().flatten())
            .collect()
    })
}

/// Scan with every registered provider. One provider failing, even panicking,
/// does not stop the others.
///
/// It takes two steps. First every tool reads its own data, which also says
/// which project folders it has worked in, and looks into those. Then every
/// tool looks into the folders the others named: a project Claude Code
/// worked in can hold skills for Codex, whether or not Codex ever ran there.
/// No folder is looked into twice by the same tool.
pub fn scan_all(registry: &Registry, host: &Host, request: &ScanRequest) -> Inventory {
    let started = Instant::now();
    let all: Vec<&dyn Provider> = registry.iter().collect();
    let mut providers = Vec::new();
    let mut found = Found::default();
    let stopped = |provider: &dyn Provider| {
        let info = provider.info();
        Diagnostic {
            level: Level::Error,
            provider: info.id,
            message: format!(
                "The {} provider stopped unexpectedly. Its items are missing from this scan.",
                info.name
            ),
            path: None,
        }
    };

    let first = each(&all, |provider| {
        (
            provider.detect(host),
            provider.capabilities(),
            provider.scan(host, request),
        )
    });
    let mut working: Vec<&dyn Provider> = Vec::new();
    // The projects each tool named itself, by the tool's id: it has looked into those.
    let mut named: HashMap<String, HashSet<String>> = HashMap::new();
    for (provider, outcome) in all.iter().zip(first) {
        let Some((detection, capabilities, scan)) = outcome else {
            found.diagnostics.push(stopped(*provider));
            continue;
        };
        named.insert(
            provider.info().id,
            scan.entities
                .iter()
                .filter(|entity| entity.kind == Kind::Project)
                .filter_map(|entity| entity.project.clone())
                .collect(),
        );
        found.absorb(scan);
        providers.push(ProviderReport {
            info: provider.info(),
            detection,
            capabilities,
        });
        working.push(*provider);
    }

    let folders: Vec<(&Option<String>, &String)> = found
        .entities
        .iter()
        .filter(|entity| entity.kind == Kind::Project)
        .map(|entity| (&entity.project, &entity.source.path))
        .collect();
    let second = each(&working, |provider| {
        let own = named.get(&provider.info().id);
        let others: Vec<String> = folders
            .iter()
            .filter(|(key, _)| {
                !key.as_ref()
                    .is_some_and(|key| own.is_some_and(|own| own.contains(key)))
            })
            .map(|(_, path)| (*path).clone())
            .collect();
        if others.is_empty() {
            Scan::default()
        } else {
            provider.scan_projects(host, &others)
        }
    });
    for (provider, outcome) in working.iter().zip(second) {
        match outcome {
            Some(scan) => found.absorb(scan),
            None => found.diagnostics.push(stopped(*provider)),
        }
    }
    let Found {
        mut entities,
        edges,
        diagnostics,
        mut disk,
        ..
    } = found;

    // What each session is resumed with, for the screens to offer it. Only
    // described here: the program is looked for when a terminal is opened.
    for entity in entities
        .iter_mut()
        .filter(|entity| entity.kind == Kind::Session)
    {
        if let Some(provider) = registry.get(&entity.provider)
            && let Ok(resume) = provider.resume(host, entity)
            && let Some(attrs) = entity.attrs.as_object_mut()
        {
            attrs.insert(
                "resumeCommand".to_string(),
                serde_json::Value::String(resume.display()),
            );
        }
    }

    entities.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    disk.sort_by_key(|entry| std::cmp::Reverse(entry.bytes));

    let counts = Kind::ALL
        .iter()
        .map(|kind| KindCount {
            kind: *kind,
            count: entities.iter().filter(|e| e.kind == *kind).count() as u64,
        })
        .collect();

    let scanned_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0);

    Inventory {
        providers,
        entities,
        edges,
        diagnostics,
        disk,
        counts,
        scanned_at_ms,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        read_only: true,
    }
}
