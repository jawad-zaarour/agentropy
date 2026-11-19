//! Runs every provider and merges what they found into one inventory.

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::host::Host;
use crate::model::{
    Capabilities, Detection, Diagnostic, DiskEntry, Edge, Entity, Kind, Level, ProviderInfo,
    ScanRequest,
};
use crate::provider::Registry;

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

/// Scan with every registered provider. One provider failing, even panicking,
/// does not stop the others.
pub fn scan_all(registry: &Registry, host: &Host, request: &ScanRequest) -> Inventory {
    let started = Instant::now();
    let mut providers = Vec::new();
    let mut entities: Vec<Entity> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut edges: Vec<Edge> = Vec::new();
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut disk: Vec<DiskEntry> = Vec::new();

    for provider in registry.iter() {
        let info = provider.info();
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            (
                provider.detect(host),
                provider.capabilities(),
                provider.scan(host, request),
            )
        }));
        let (detection, capabilities, scan) = match outcome {
            Ok(result) => result,
            Err(_) => {
                diagnostics.push(Diagnostic {
                    level: Level::Error,
                    provider: info.id.clone(),
                    message: format!(
                        "The {} provider stopped unexpectedly. Its items are missing from this scan.",
                        info.name
                    ),
                    path: None,
                });
                continue;
            }
        };

        for entity in scan.entities {
            match index.get(&entity.id) {
                // A file several tools read is reported once, listing all of them.
                Some(&position) => {
                    let existing = &mut entities[position];
                    for consumer in entity.consumers {
                        if !existing.consumers.contains(&consumer) {
                            existing.consumers.push(consumer);
                        }
                    }
                }
                None => {
                    index.insert(entity.id.clone(), entities.len());
                    entities.push(entity);
                }
            }
        }
        for edge in scan.edges {
            if !edges.contains(&edge) {
                edges.push(edge);
            }
        }
        diagnostics.extend(scan.diagnostics);
        disk.extend(scan.disk);
        providers.push(ProviderReport {
            info,
            detection,
            capabilities,
        });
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
