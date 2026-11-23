//! Web & GitHub catalog discovery for Claude Code Skills, Subagents, and Hooks.
//!
//! Design goals:
//! - **Real web search**: queries live open registries (`skills.sh` and `aitmpl.com`
//!   Catalog API v1) plus optional GitHub repository discovery (`api.github.com`).
//! - **Accuracy**: word-token relevance scoring prevents false-positive substring
//!   traps (e.g. `"java"` never matches `"javascript"`).
//! - **Low memory & CPU**: remote catalog indexes are stripped to compact metadata
//!   structs (~200 KB total across all tabs) with a 15-minute TTL and bounded
//!   16-repo LRU tree cache; network requests fan out in parallel via `thread::scope`
//!   reusing `Host`'s pooled TLS agent.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::frontmatter;
use crate::hook_files::{named_in, place_of};
use crate::host::Host;
use crate::model::{
    CatalogCompanionFile, CatalogDetail, CatalogHookFile, CatalogItem, CatalogKind,
    CatalogSearchResult, CatalogSource, HookHandlerType, HookInput, Scope, SkillExtraFile,
};

const AITMPL_MAX_BYTES: u64 = 2 * 1024 * 1024;
const TREE_MAX_BYTES: u64 = 2 * 1024 * 1024;
const COMPANION_MAX_BYTES: u64 = 256 * 1024;
const TOTAL_COMPANIONS_MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_COMPANION_FILES: usize = 40;
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_CACHED_TREES: usize = 16;
const MAX_RESULTS: usize = 50;
const MAX_POPULAR: usize = 30;

/// Binary or archive extensions excluded from companion text-file discovery.
const BINARY_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".pdf", ".zip", ".tar", ".gz",
    ".tgz", ".7z", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".exe", ".dll", ".so", ".dylib",
    ".jar", ".war", ".class", ".pyc", ".wasm", ".mp3", ".mp4", ".mov",
];

/// Compact in-memory representation of an `aitmpl.com` catalog entry (~200 bytes).
#[derive(Clone, Debug)]
struct CompactCatalogEntry {
    name: String,
    slug: String,
    category: String,
    path: String,
    description: String,
    downloads: u64,
    source_url: Option<String>,
}

struct TimedEntries {
    fetched_at: Instant,
    entries: Vec<CompactCatalogEntry>,
}

#[derive(Clone, Debug)]
struct RepoBlob {
    path: String,
    size: Option<u64>,
}

struct TimedTree {
    fetched_at: Instant,
    /// Non-binary blobs (`<= 256 KB`) so skill discovery and sibling companion files work
    /// from one cached tree response.
    blobs: Vec<RepoBlob>,
}

static AITMPL_CACHE: LazyLock<Mutex<HashMap<String, TimedEntries>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static TREE_CACHE: LazyLock<Mutex<HashMap<String, TimedTree>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize)]
struct SkillsShResponse {
    #[serde(default)]
    skills: Vec<SkillsShEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillsShEntry {
    source: String,
    skill_id: String,
    name: String,
    #[serde(default)]
    installs: u64,
}

#[derive(Deserialize)]
struct AitmplResponse {
    #[serde(default)]
    components: Vec<AitmplEntry>,
}

#[derive(Deserialize)]
struct AitmplEntry {
    name: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    downloads: u64,
    #[serde(default)]
    urls: Option<AitmplUrls>,
}

#[derive(Deserialize)]
struct AitmplUrls {
    #[serde(default)]
    source: Option<String>,
}

#[derive(Deserialize)]
struct GithubRepoSearchResponse {
    #[serde(default)]
    items: Vec<GithubRepoEntry>,
}

#[derive(Deserialize)]
struct GithubRepoEntry {
    full_name: String,
    #[serde(default)]
    stargazers_count: u64,
}

#[derive(Deserialize)]
struct GitTreeResponse {
    #[serde(default)]
    tree: Vec<TreeEntry>,
}

#[derive(Deserialize)]
struct TreeEntry {
    path: String,
    #[serde(rename = "type")]
    entry_type: String,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Deserialize)]
struct AitmplComponentContent {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    meta: Option<AitmplComponentMeta>,
}

#[derive(Deserialize)]
struct AitmplComponentMeta {
    #[serde(default)]
    files: Vec<AitmplMetaFile>,
}

#[derive(Deserialize)]
struct AitmplMetaFile {
    path: String,
    #[serde(default)]
    bytes: Option<u64>,
}

/// Search open web registries (`skills.sh`, `aitmpl.com`) and optionally live GitHub
/// repositories (`include_github`) for `kind` matching `query`.
///
/// An empty query returns zero items immediately without touching the network.
pub fn search_catalog(
    host: &Host,
    kind: CatalogKind,
    query: &str,
    include_github: bool,
) -> CatalogSearchResult {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return CatalogSearchResult {
            items: Vec::new(),
            online_error: None,
        };
    }

    // Direct `owner/repo` or `https://github.com/owner/repo` inspection.
    if let Some((owner, repo, sub_filter)) = parse_repo_query(trimmed) {
        return match load_repo_paths(host, &owner, &repo) {
            Ok(paths) => {
                let mut items = items_from_repo_paths(&owner, &repo, kind, &paths);
                if !sub_filter.is_empty() {
                    items = rank_and_filter(items, &sub_filter);
                } else {
                    items.truncate(MAX_RESULTS);
                }
                CatalogSearchResult {
                    items,
                    online_error: None,
                }
            }
            Err(err) => CatalogSearchResult {
                items: Vec::new(),
                online_error: Some(err),
            },
        };
    }

    let mut candidates = Vec::new();
    let mut errors = Vec::new();

    std::thread::scope(|scope| {
        let skillssh_handle = if kind == CatalogKind::Skill {
            Some(scope.spawn(|| search_skills_sh(host, trimmed)))
        } else {
            None
        };

        let aitmpl_handle = scope.spawn(|| search_aitmpl(host, kind, trimmed));

        let voltagent_handle = if kind == CatalogKind::Agent {
            Some(scope.spawn(|| {
                let paths = load_repo_paths(host, "VoltAgent", "awesome-claude-code-subagents")?;
                Ok::<Vec<CatalogItem>, String>(items_from_repo_paths(
                    "VoltAgent",
                    "awesome-claude-code-subagents",
                    CatalogKind::Agent,
                    &paths,
                ))
            }))
        } else {
            None
        };

        let github_handle = if include_github {
            Some(scope.spawn(|| search_github_repos(host, kind, trimmed)))
        } else {
            None
        };

        if let Some(handle) = skillssh_handle {
            match handle
                .join()
                .unwrap_or_else(|_| Err("skills.sh worker panicked".into()))
            {
                Ok(list) => candidates.extend(list),
                Err(err) => errors.push(err),
            }
        }

        match aitmpl_handle
            .join()
            .unwrap_or_else(|_| Err("aitmpl worker panicked".into()))
        {
            Ok(list) => candidates.extend(list),
            Err(err) => errors.push(err),
        }

        if let Some(handle) = voltagent_handle
            && let Ok(Ok(list)) = handle.join()
        {
            candidates.extend(list);
        }

        if let Some(handle) = github_handle {
            match handle
                .join()
                .unwrap_or_else(|_| Err("GitHub search worker panicked".into()))
            {
                Ok(list) => candidates.extend(list),
                Err(err) => errors.push(err),
            }
        }
    });

    let ranked = rank_and_filter(candidates, trimmed);
    let online_error = if ranked.is_empty() && !errors.is_empty() {
        Some(errors.join(" | "))
    } else if include_github && errors.iter().any(|e| e.contains("GitHub")) {
        errors.into_iter().find(|e| e.contains("GitHub"))
    } else {
        None
    };

    CatalogSearchResult {
        items: ranked,
        online_error,
    }
}

/// The most-installed entries of a kind in the open registry index: what the
/// catalog lists before anything has been typed.
///
/// One request per kind, answered from the same 15-minute cache that search
/// uses. Only `aitmpl.com` publishes a full index with download counts, so it
/// is the only source here; `skills.sh` and GitHub answer searches.
pub fn popular_catalog(host: &Host, kind: CatalogKind) -> CatalogSearchResult {
    match search_aitmpl(host, kind, "") {
        Ok(mut items) => {
            items.sort_by(|a, b| {
                b.installs
                    .unwrap_or(0)
                    .cmp(&a.installs.unwrap_or(0))
                    .then_with(|| a.name.cmp(&b.name))
            });
            items.truncate(MAX_POPULAR);
            CatalogSearchResult {
                items,
                online_error: None,
            }
        }
        Err(err) => CatalogSearchResult {
            items: Vec::new(),
            online_error: Some(err),
        },
    }
}

/// Fetch full previewable Markdown or parsed Hook definition (plus any sibling
/// companion files inside a skill directory) for a selected catalog item.
pub fn fetch_catalog_detail(host: &Host, item: &CatalogItem) -> Result<CatalogDetail, String> {
    if item.kind == CatalogKind::Hook {
        if let Some(preset) = &item.hook_preset {
            return Ok(CatalogDetail {
                content: item.content.clone(),
                description: Some(item.description.clone()),
                source_url: item.source_url.clone(),
                hook_preset: Some(preset.clone()),
                companion_files: Vec::new(),
                hook_files: Vec::new(),
                hook_notes: Vec::new(),
            });
        }
        let url = item
            .download_url
            .as_deref()
            .ok_or_else(|| "This hook entry does not have a downloadable JSON URL.".to_string())?;
        let raw_json = host.http_get(url)?;
        let (preset, desc) = parse_remote_hook_json(&raw_json)?;
        let (hook_files, hook_notes) = serde_json::from_str::<serde_json::Value>(&raw_json)
            .map(|entry| hook_needs(host, &entry, url))
            .unwrap_or_default();
        return Ok(CatalogDetail {
            content: Some(raw_json),
            description: desc.or_else(|| Some(item.description.clone())),
            source_url: item.source_url.clone(),
            hook_preset: Some(preset),
            companion_files: Vec::new(),
            hook_files,
            hook_notes,
        });
    }

    if let Some(content) = &item.content {
        let desc = extract_markdown_description(content);
        return Ok(CatalogDetail {
            content: Some(content.clone()),
            description: desc,
            source_url: item.source_url.clone(),
            hook_preset: None,
            companion_files: Vec::new(),
            hook_files: Vec::new(),
            hook_notes: Vec::new(),
        });
    }

    // `aitmpl.com` skills provide both SKILL.md content and a `meta.files` manifest in one JSON call.
    if item.kind == CatalogKind::Skill
        && let Some(entry_path) = item.id.strip_prefix("aitmpl:skills:")
        && let Ok(detail) = fetch_aitmpl_skill_detail(host, entry_path, item.source_url.as_deref())
    {
        return Ok(detail);
    }

    // `skills.sh` entries resolve dynamically against `owner/repo` on GitHub.
    if item.id.starts_with("skillssh:") {
        let (markdown, resolved_source_url, companions) =
            resolve_skills_sh_detail(host, &item.author, &item.slug)?;
        let desc = extract_markdown_description(&markdown);
        return Ok(CatalogDetail {
            content: Some(markdown),
            description: desc,
            source_url: Some(resolved_source_url),
            hook_preset: None,
            companion_files: companions,
            hook_files: Vec::new(),
            hook_notes: Vec::new(),
        });
    }

    // `gh:owner/repo:path` skills also inspect cached repo blobs for sibling companion files.
    if item.kind == CatalogKind::Skill
        && let Some(rest) = item.id.strip_prefix("gh:")
        && let Some((repo_full, skill_md_path)) = rest.split_once(':')
        && let Some((owner, repo)) = repo_full.split_once('/')
    {
        let url = item
            .download_url
            .as_deref()
            .ok_or_else(|| "This item has no download URL.".to_string())?;
        let markdown = host.http_get(url)?;
        let desc = extract_markdown_description(&markdown);
        let companions = load_repo_blobs(host, owner, repo)
            .map(|blobs| companions_in_skill_folder(owner, repo, skill_md_path, &blobs))
            .unwrap_or_default();
        let source_url = skill_source_url(owner, repo, skill_md_path, !companions.is_empty());
        return Ok(CatalogDetail {
            content: Some(markdown),
            description: desc,
            source_url: Some(source_url),
            hook_preset: None,
            companion_files: companions,
            hook_files: Vec::new(),
            hook_notes: Vec::new(),
        });
    }

    let url = item
        .download_url
        .as_deref()
        .ok_or_else(|| "This item has no download URL.".to_string())?;
    let markdown = host.http_get(url)?;
    let desc = extract_markdown_description(&markdown);
    Ok(CatalogDetail {
        content: Some(markdown),
        description: desc,
        source_url: item.source_url.clone(),
        hook_preset: None,
        companion_files: Vec::new(),
        hook_files: Vec::new(),
        hook_notes: Vec::new(),
    })
}

/// Download a single companion file (`<= 256 KB`) so the user can preview it in the UI.
pub fn fetch_companion_preview(host: &Host, download_url: &str) -> Result<String, String> {
    host.http_get_with_limit(download_url, COMPANION_MAX_BYTES)
}

/// Download all companion files for a skill in bounded parallel batches right before creating
/// the install plan.
pub fn fetch_skill_companions(
    host: &Host,
    files: &[CatalogCompanionFile],
) -> Result<Vec<SkillExtraFile>, String> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    if files.len() > MAX_COMPANION_FILES {
        return Err(format!(
            "Skill has too many companion files ({}, max {MAX_COMPANION_FILES}).",
            files.len()
        ));
    }

    let mut collected: Vec<SkillExtraFile> = Vec::with_capacity(files.len());
    let mut total_bytes: usize = 0;

    for chunk in files.chunks(8) {
        let mut chunk_results: Vec<Result<SkillExtraFile, String>> =
            Vec::with_capacity(chunk.len());
        std::thread::scope(|scope| {
            let handles: Vec<_> = chunk
                .iter()
                .map(|file| {
                    scope.spawn(move || {
                        if !is_safe_companion_rel_path(&file.relative_path) {
                            return Err(format!(
                                "Skipped unsafe companion path '{}'.",
                                file.relative_path
                            ));
                        }
                        let content =
                            host.http_get_with_limit(&file.download_url, COMPANION_MAX_BYTES)?;
                        Ok(SkillExtraFile {
                            relative_path: file.relative_path.clone(),
                            content,
                        })
                    })
                })
                .collect();

            for handle in handles {
                chunk_results.push(
                    handle
                        .join()
                        .unwrap_or_else(|_| Err("Companion download worker panicked.".into())),
                );
            }
        });

        for res in chunk_results {
            let extra = res?;
            total_bytes += extra.content.len();
            if total_bytes > TOTAL_COMPANIONS_MAX_BYTES {
                return Err(
                    "Total size of skill companion files exceeded the 2 MB safety limit."
                        .to_string(),
                );
            }
            collected.push(extra);
        }
    }

    Ok(collected)
}

fn fetch_aitmpl_skill_detail(
    host: &Host,
    entry_path: &str,
    default_source_url: Option<&str>,
) -> Result<CatalogDetail, String> {
    let url = format!("https://www.aitmpl.com/component-content/skills/{entry_path}.json");
    let raw = host.http_get(&url)?;
    let parsed: AitmplComponentContent =
        serde_json::from_str(&raw).map_err(|e| format!("aitmpl content parse error: {e}"))?;
    let markdown = parsed
        .content
        .filter(|c| !c.trim().is_empty())
        .ok_or_else(|| "Empty skill content".to_string())?;

    let mut companions = Vec::new();
    if let Some(meta) = parsed.meta {
        for f in meta.files {
            if f.path.eq_ignore_ascii_case("SKILL.md") || !is_safe_companion_rel_path(&f.path) {
                continue;
            }
            if f.bytes.unwrap_or(0) > COMPANION_MAX_BYTES {
                continue;
            }
            companions.push(CatalogCompanionFile {
                download_url: format!(
                    "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/skills/{entry_path}/{}",
                    f.path
                ),
                relative_path: f.path,
                size_bytes: f.bytes,
            });
            if companions.len() >= MAX_COMPANION_FILES {
                break;
            }
        }
    }

    let desc = extract_markdown_description(&markdown);
    Ok(CatalogDetail {
        content: Some(markdown),
        description: desc,
        source_url: default_source_url.map(str::to_string).or_else(|| {
            Some(format!(
                "https://github.com/davila7/claude-code-templates/tree/main/cli-tool/components/skills/{entry_path}"
            ))
        }),
        hook_preset: None,
        companion_files: companions,
            hook_files: Vec::new(),
            hook_notes: Vec::new(),
    })
}

/// Resolve a `skills.sh` entry (`owner/repo` + `skill_id`) to its raw `SKILL.md`
/// content, GitHub folder/blob URL, and sibling companion files (`references/`, `scripts/`, etc.).
fn resolve_skills_sh_detail(
    host: &Host,
    repo_full: &str,
    skill_id: &str,
) -> Result<(String, String, Vec<CatalogCompanionFile>), String> {
    let (owner, repo) = repo_full
        .split_once('/')
        .ok_or_else(|| format!("Invalid repository identifier: {repo_full}"))?;

    // Load cached repo blobs if available (gives both exact SKILL.md path and sibling files!).
    let cached_blobs = load_repo_blobs(host, owner, repo).ok();

    let mut resolved_md_path: Option<String> = None;
    let mut resolved_md: Option<String> = None;

    // Fast path: check standard locations first.
    for candidate in [
        format!("skills/{skill_id}/SKILL.md"),
        format!(".claude/skills/{skill_id}/SKILL.md"),
        format!("{skill_id}/SKILL.md"),
    ] {
        let exists_in_tree = cached_blobs
            .as_ref()
            .map(|blobs| blobs.iter().any(|b| b.path == candidate))
            .unwrap_or(true);
        if !exists_in_tree {
            continue;
        }
        let raw_url = format!("https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{candidate}");
        if let Ok(md) = host.http_get(&raw_url)
            && !md.trim().is_empty()
        {
            resolved_md_path = Some(candidate);
            resolved_md = Some(md);
            break;
        }
    }

    // Fallback: locate nested `*/{skill_id}/SKILL.md` in repository tree.
    if resolved_md.is_none() {
        let blobs = match &cached_blobs {
            Some(b) => b.clone(),
            None => load_repo_blobs(host, owner, repo)?,
        };
        let target_suffix = format!("/{}/skill.md", skill_id.to_lowercase());
        let target_root = format!("{}/skill.md", skill_id.to_lowercase());
        let matched = blobs
            .iter()
            .find(|b| {
                let lower = b.path.to_lowercase();
                lower.ends_with(&target_suffix) || lower == target_root
            })
            .or_else(|| {
                let slug = slugify(skill_id);
                blobs.iter().find(|b| {
                    let lower = b.path.to_lowercase();
                    lower.ends_with("/skill.md") && lower.contains(&slug)
                })
            })
            .ok_or_else(|| {
                format!("Could not locate SKILL.md for '{skill_id}' in {owner}/{repo}.")
            })?;

        let raw_url = format!(
            "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{}",
            matched.path
        );
        let md = host.http_get(&raw_url)?;
        resolved_md_path = Some(matched.path.clone());
        resolved_md = Some(md);
    }

    let skill_md_path = resolved_md_path.unwrap();
    let markdown = resolved_md.unwrap();
    let companions = cached_blobs
        .as_deref()
        .map(|blobs| companions_in_skill_folder(owner, repo, &skill_md_path, blobs))
        .unwrap_or_default();
    let source_url = skill_source_url(owner, repo, &skill_md_path, !companions.is_empty());

    Ok((markdown, source_url, companions))
}

fn skill_source_url(owner: &str, repo: &str, skill_md_path: &str, has_companions: bool) -> String {
    if let Some((folder, _)) = skill_md_path.rsplit_once('/')
        && !folder.is_empty()
    {
        return format!("https://github.com/{owner}/{repo}/tree/HEAD/{folder}");
    }
    if has_companions {
        format!("https://github.com/{owner}/{repo}")
    } else {
        format!("https://github.com/{owner}/{repo}/blob/HEAD/{skill_md_path}")
    }
}

fn companions_in_skill_folder(
    owner: &str,
    repo: &str,
    skill_md_path: &str,
    blobs: &[RepoBlob],
) -> Vec<CatalogCompanionFile> {
    let folder = skill_md_path
        .rsplit_once('/')
        .map(|(dir, _)| dir)
        .unwrap_or("");
    let prefix = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };

    let mut out = Vec::new();
    for blob in blobs {
        let Some(rel) = (if prefix.is_empty() {
            Some(blob.path.as_str())
        } else {
            blob.path.strip_prefix(&prefix)
        }) else {
            continue;
        };

        if rel.eq_ignore_ascii_case("SKILL.md") || !is_safe_companion_rel_path(rel) {
            continue;
        }
        // When SKILL.md sits at repo root, only pull explicit skill companion subfolders.
        if prefix.is_empty()
            && ![
                "references/",
                "scripts/",
                "templates/",
                "examples/",
                "assets/",
            ]
            .iter()
            .any(|allowed| rel.starts_with(allowed))
        {
            continue;
        }
        if blob.size.unwrap_or(0) > COMPANION_MAX_BYTES {
            continue;
        }

        out.push(CatalogCompanionFile {
            relative_path: rel.to_string(),
            download_url: format!(
                "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{}",
                blob.path
            ),
            size_bytes: blob.size,
        });
        if out.len() >= MAX_COMPANION_FILES {
            break;
        }
    }
    out
}

fn is_safe_companion_rel_path(rel: &str) -> bool {
    if rel.is_empty()
        || rel.len() > 180
        || rel.starts_with('/')
        || rel.contains('\\')
        || rel.contains(':')
    {
        return false;
    }
    let lower = rel.to_lowercase();
    if BINARY_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
        return false;
    }
    let segments: Vec<&str> = rel.split('/').collect();
    if segments.len() > 6 {
        return false;
    }
    segments.iter().all(|seg| {
        !seg.is_empty()
            && *seg != "."
            && *seg != ".."
            && !seg.starts_with(".git")
            && !seg.starts_with(".env")
            && *seg != "node_modules"
            && !seg.ends_with(".key")
            && !seg.ends_with(".pem")
            && crate::fsutil::is_portable_name(seg)
    })
}

fn search_skills_sh(host: &Host, query: &str) -> Result<Vec<CatalogItem>, String> {
    let encoded = url_encode(query);
    let url = format!("https://skills.sh/api/search?q={encoded}&limit=40");
    let body = host.http_get(&url)?;
    let parsed: SkillsShResponse =
        serde_json::from_str(&body).map_err(|e| format!("skills.sh parse error: {e}"))?;

    let mut out = Vec::with_capacity(parsed.skills.len());
    for entry in parsed.skills {
        let slug = slugify(&entry.skill_id);
        if slug.is_empty() || !entry.source.contains('/') {
            continue;
        }
        let repo_name = entry.source.split('/').nth(1).unwrap_or("skills");
        out.push(CatalogItem {
            id: format!("skillssh:{}:{}", entry.source, entry.skill_id),
            kind: CatalogKind::Skill,
            name: humanize_slug(&entry.name),
            slug,
            // skills.sh lists no description. The real one is read from the
            // skill's own frontmatter when the entry is opened.
            description: String::new(),
            author: entry.source.clone(),
            category: repo_name.to_string(),
            installs: Some(entry.installs),
            tags: vec!["skills.sh".to_string()],
            source: CatalogSource::WebRegistry,
            source_url: Some(format!("https://github.com/{}", entry.source)),
            download_url: None,
            content: None,
            hook_preset: None,
        });
    }
    Ok(out)
}

fn search_aitmpl(host: &Host, kind: CatalogKind, _query: &str) -> Result<Vec<CatalogItem>, String> {
    let type_slug = match kind {
        CatalogKind::Skill => "skills",
        CatalogKind::Agent => "agents",
        CatalogKind::Hook => "hooks",
    };
    let entries = load_aitmpl_entries(host, type_slug)?;
    let mut out = Vec::with_capacity(entries.len());
    for entry in entries {
        let raw_url = match kind {
            CatalogKind::Skill => format!(
                "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/skills/{}/SKILL.md",
                entry.path
            ),
            CatalogKind::Agent => format!(
                "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/agents/{}",
                entry.path
            ),
            CatalogKind::Hook => format!(
                "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/hooks/{}",
                entry.path
            ),
        };
        out.push(CatalogItem {
            id: format!("aitmpl:{type_slug}:{}", entry.path),
            kind,
            name: humanize_slug(&entry.name),
            slug: entry.slug,
            description: entry.description,
            author: "davila7/claude-code-templates".to_string(),
            category: if entry.category.is_empty() {
                "community".to_string()
            } else {
                entry.category
            },
            installs: Some(entry.downloads),
            tags: vec!["aitmpl".to_string()],
            source: CatalogSource::WebRegistry,
            source_url: entry.source_url,
            download_url: Some(raw_url),
            content: None,
            hook_preset: None,
        });
    }
    Ok(out)
}

fn load_aitmpl_entries(host: &Host, type_slug: &str) -> Result<Vec<CompactCatalogEntry>, String> {
    if !host.is_fixture()
        && let Ok(cache) = AITMPL_CACHE.lock()
        && let Some(cached) = cache.get(type_slug)
        && cached.fetched_at.elapsed() < CACHE_TTL
    {
        return Ok(cached.entries.clone());
    }

    let url = format!("https://www.aitmpl.com/api/v1/catalog/{type_slug}.json");
    let body = host.http_get_with_limit(&url, AITMPL_MAX_BYTES)?;
    let parsed: AitmplResponse =
        serde_json::from_str(&body).map_err(|e| format!("Catalog index parse error: {e}"))?;

    let entries: Vec<CompactCatalogEntry> = parsed
        .components
        .into_iter()
        .filter_map(|c| {
            let slug = slugify(&c.name);
            if slug.is_empty() || c.path.is_empty() {
                return None;
            }
            Some(CompactCatalogEntry {
                name: c.name,
                slug,
                category: c.category,
                path: c.path,
                description: clean_description(c.description.as_deref().unwrap_or("")),
                downloads: c.downloads,
                source_url: c.urls.and_then(|u| u.source),
            })
        })
        .collect();

    if !host.is_fixture()
        && let Ok(mut cache) = AITMPL_CACHE.lock()
    {
        cache.insert(
            type_slug.to_string(),
            TimedEntries {
                fetched_at: Instant::now(),
                entries: entries.clone(),
            },
        );
    }
    Ok(entries)
}

fn search_github_repos(
    host: &Host,
    kind: CatalogKind,
    query: &str,
) -> Result<Vec<CatalogItem>, String> {
    let kind_hint = match kind {
        CatalogKind::Skill => "claude skills",
        CatalogKind::Agent => "claude subagents OR agents",
        CatalogKind::Hook => "claude code hooks",
    };
    let encoded = url_encode(&format!("{kind_hint} {query}"));
    let url =
        format!("https://api.github.com/search/repositories?q={encoded}&sort=stars&per_page=4");
    let body = host
        .http_get(&url)
        .map_err(|e| format!("GitHub search error: {e}"))?;
    let parsed: GithubRepoSearchResponse =
        serde_json::from_str(&body).map_err(|e| format!("GitHub search parse error: {e}"))?;

    let top_repos: Vec<(String, String, u64)> = parsed
        .items
        .into_iter()
        .take(4)
        .filter_map(|r| {
            let (owner, repo) = r.full_name.split_once('/')?;
            Some((owner.to_string(), repo.to_string(), r.stargazers_count))
        })
        .collect();

    let mut discovered = Vec::new();
    std::thread::scope(|scope| {
        let handles: Vec<_> = top_repos
            .iter()
            .map(|(owner, repo, stars)| {
                scope.spawn(move || {
                    let paths = load_repo_paths(host, owner, repo)?;
                    let mut repo_items = items_from_repo_paths(owner, repo, kind, &paths);
                    for item in &mut repo_items {
                        item.installs = Some(*stars);
                    }
                    Ok::<Vec<CatalogItem>, String>(repo_items)
                })
            })
            .collect();

        for handle in handles {
            if let Ok(Ok(items)) = handle.join() {
                discovered.extend(items);
            }
        }
    });

    Ok(discovered)
}

fn load_repo_paths(host: &Host, owner: &str, repo: &str) -> Result<Vec<String>, String> {
    let blobs = load_repo_blobs(host, owner, repo)?;
    Ok(blobs.into_iter().map(|b| b.path).collect())
}

fn load_repo_blobs(host: &Host, owner: &str, repo: &str) -> Result<Vec<RepoBlob>, String> {
    let key = format!("{owner}/{repo}").to_lowercase();
    if !host.is_fixture()
        && let Ok(cache) = TREE_CACHE.lock()
        && let Some(cached) = cache.get(&key)
        && cached.fetched_at.elapsed() < CACHE_TTL
    {
        return Ok(cached.blobs.clone());
    }

    let url = format!("https://api.github.com/repos/{owner}/{repo}/git/trees/HEAD?recursive=1");
    let body = host.http_get_with_limit(&url, TREE_MAX_BYTES)?;
    let parsed: GitTreeResponse =
        serde_json::from_str(&body).map_err(|e| format!("GitHub tree parse error: {e}"))?;

    // Keep non-binary text/reference/script blobs (`<= 256 KB`) so both search and
    // skill companion folder discovery (`references/`, `scripts/`, `templates/`) work
    // from one cached request while staying small in memory.
    let blobs: Vec<RepoBlob> = parsed
        .tree
        .into_iter()
        .filter(|e| e.entry_type == "blob" && e.size.unwrap_or(0) <= COMPANION_MAX_BYTES)
        .filter(|e| {
            let lower = e.path.to_lowercase();
            !lower.contains("node_modules/")
                && !lower.starts_with(".git/")
                && !BINARY_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
        })
        .map(|e| RepoBlob {
            path: e.path,
            size: e.size,
        })
        .collect();

    if !host.is_fixture()
        && let Ok(mut cache) = TREE_CACHE.lock()
    {
        if cache.len() >= MAX_CACHED_TREES
            && let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
        {
            cache.remove(&oldest_key);
        }
        cache.insert(
            key,
            TimedTree {
                fetched_at: Instant::now(),
                blobs: blobs.clone(),
            },
        );
    }
    Ok(blobs)
}

fn items_from_repo_paths(
    owner: &str,
    repo: &str,
    kind: CatalogKind,
    paths: &[String],
) -> Vec<CatalogItem> {
    let mut out = Vec::new();

    for path in paths {
        let lower = path.to_lowercase();
        match kind {
            CatalogKind::Skill => {
                if !lower.ends_with("/skill.md") && lower != "skill.md" {
                    continue;
                }
                let parent = path
                    .rsplit_once('/')
                    .map(|(dir, _)| dir.rsplit('/').next().unwrap_or(repo))
                    .unwrap_or(repo);
                let slug = slugify(parent);
                if slug.is_empty() {
                    continue;
                }
                let category = path
                    .split('/')
                    .nth_back(2)
                    .filter(|seg| !seg.eq_ignore_ascii_case("skills") && *seg != ".claude")
                    .unwrap_or(repo);
                out.push(CatalogItem {
                    id: format!("gh:{owner}/{repo}:{path}"),
                    kind: CatalogKind::Skill,
                    name: humanize_slug(parent),
                    slug,
                    description: format!("{path} in {owner}/{repo}"),
                    author: format!("{owner}/{repo}"),
                    category: category.to_string(),
                    installs: None,
                    tags: vec![repo.to_string()],
                    source: CatalogSource::Github,
                    source_url: Some(format!(
                        "https://github.com/{owner}/{repo}/blob/HEAD/{path}"
                    )),
                    download_url: Some(format!(
                        "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{path}"
                    )),
                    content: None,
                    hook_preset: None,
                });
            }
            CatalogKind::Agent => {
                if !lower.ends_with(".md")
                    || lower.ends_with("readme.md")
                    || lower.ends_with("contributing.md")
                    || lower.ends_with("license.md")
                    || lower.ends_with("changelog.md")
                    || lower.ends_with("claude.md")
                    || lower.ends_with("agents.md")
                    || lower.ends_with("skill.md")
                {
                    continue;
                }
                // Only treat `.md` files inside agent/category directories as subagents,
                // unless the repository itself is a dedicated subagents repo.
                let in_agent_dir = lower.contains("agent") || lower.starts_with("categories/");
                let dedicated_repo = repo.to_lowercase().contains("agent");
                if !in_agent_dir && !dedicated_repo {
                    continue;
                }
                let stem = path
                    .rsplit('/')
                    .next()
                    .and_then(|f| f.strip_suffix(".md"))
                    .unwrap_or("");
                let slug = slugify(stem);
                if slug.is_empty() {
                    continue;
                }
                let category = path
                    .rsplit_once('/')
                    .and_then(|(dir, _)| dir.rsplit('/').next())
                    .unwrap_or("subagent");
                out.push(CatalogItem {
                    id: format!("gh:{owner}/{repo}:{path}"),
                    kind: CatalogKind::Agent,
                    name: humanize_slug(stem),
                    slug,
                    description: format!("{path} in {owner}/{repo}"),
                    author: format!("{owner}/{repo}"),
                    category: category.to_string(),
                    installs: None,
                    tags: vec![repo.to_string()],
                    source: CatalogSource::Github,
                    source_url: Some(format!(
                        "https://github.com/{owner}/{repo}/blob/HEAD/{path}"
                    )),
                    download_url: Some(format!(
                        "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{path}"
                    )),
                    content: None,
                    hook_preset: None,
                });
            }
            CatalogKind::Hook => {
                if !lower.ends_with(".json")
                    || !lower.contains("hook")
                    || lower.ends_with("package.json")
                    || lower.ends_with("tsconfig.json")
                    || lower.contains("compressed")
                {
                    continue;
                }
                let stem = path
                    .rsplit('/')
                    .next()
                    .and_then(|f| f.strip_suffix(".json"))
                    .unwrap_or("");
                let slug = slugify(stem);
                if slug.is_empty() {
                    continue;
                }
                out.push(CatalogItem {
                    id: format!("gh:{owner}/{repo}:{path}"),
                    kind: CatalogKind::Hook,
                    name: humanize_slug(stem),
                    slug,
                    description: format!("{path} in {owner}/{repo}"),
                    author: format!("{owner}/{repo}"),
                    category: "github-hook".to_string(),
                    installs: None,
                    tags: vec![repo.to_string()],
                    source: CatalogSource::Github,
                    source_url: Some(format!(
                        "https://github.com/{owner}/{repo}/blob/HEAD/{path}"
                    )),
                    download_url: Some(format!(
                        "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/{path}"
                    )),
                    content: None,
                    hook_preset: None,
                });
            }
        }
    }
    out
}

/// Rank, filter, and deduplicate candidates against `query`.
fn rank_and_filter(candidates: Vec<CatalogItem>, query: &str) -> Vec<CatalogItem> {
    let q_tokens = tokenize(query);
    if q_tokens.is_empty() {
        return Vec::new();
    }

    let mut best_by_key: HashMap<(String, String), (f64, CatalogItem)> = HashMap::new();

    for item in candidates {
        let base_score = relevance_score(&item, &q_tokens);
        if base_score <= 0.0 {
            continue;
        }
        let pop_bonus = item
            .installs
            .map(|n| ((n as f64) + 1.0).log10() * 8.0)
            .unwrap_or(0.0);
        let total = base_score + pop_bonus;

        let dedup_key = (item.author.to_lowercase(), item.slug.to_lowercase());
        match best_by_key.get_mut(&dedup_key) {
            Some((existing_score, existing_item)) => {
                if total > *existing_score {
                    *existing_score = total;
                    *existing_item = item;
                }
            }
            None => {
                best_by_key.insert(dedup_key, (total, item));
            }
        }
    }

    let mut scored: Vec<(f64, CatalogItem)> = best_by_key.into_values().collect();
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.name.cmp(&b.1.name))
    });
    scored
        .into_iter()
        .take(MAX_RESULTS)
        .map(|(_, item)| item)
        .collect()
}

fn relevance_score(item: &CatalogItem, q_tokens: &[String]) -> f64 {
    let name_words = tokenize(&format!("{} {}", item.slug, item.name));
    let meta_words = tokenize(&format!("{} {}", item.category, item.author));
    let desc_words: HashSet<String> = tokenize(&item.description).into_iter().collect();

    let mut score = 0.0;
    for q in q_tokens {
        let mut token_pts = 0.0;

        if name_words.iter().any(|w| w == q) {
            token_pts = 130.0;
        } else if name_words.iter().any(|w| safe_word_match(w, q)) {
            token_pts = 75.0;
        } else if meta_words.iter().any(|w| safe_word_match(w, q)) {
            token_pts = 45.0;
        } else if desc_words.contains(q)
            || (q.len() >= 4 && desc_words.iter().any(|w| safe_word_match(w, q)))
        {
            token_pts = 25.0;
        }

        // Every query word must match somewhere so multi-word queries stay relevant
        // and unrelated fuzzy items from upstream APIs are discarded.
        if token_pts == 0.0 {
            return 0.0;
        }
        score += token_pts;
    }

    if item.slug.eq_ignore_ascii_case(&q_tokens.join("-")) {
        score += 90.0;
    }
    score
}

/// Word-aware prefix/compound matching that avoids classic programming language traps
/// like `"java"` matching `"javascript"` or `"c"` matching `"css"`.
fn safe_word_match(word: &str, q: &str) -> bool {
    if word == q {
        return true;
    }
    if q == "java" && word.starts_with("javascript") {
        return false;
    }
    if q.len() >= 4 && word.starts_with(q) {
        return true;
    }
    // Allow compound words like `springboot` <-> `spring` or `boot`.
    if q.len() >= 4 && word.len() >= 6 && word.ends_with(q) {
        return true;
    }
    false
}

fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// The most files a hook brings along.
const MAX_HOOK_FILES: usize = 20;
/// How many scripts that an entry names without listing are looked for.
const MAX_HOOK_PROBES: usize = 8;

/// A path inside the catalog's folder of an entry: plain names, nothing that
/// leads out of the folder or needs care in an address.
fn is_plain_source(source: &str) -> bool {
    !source.is_empty()
        && source.len() <= 180
        && source
            .split('/')
            .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
        && source
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/' | ' '))
}

/// Every command in a hook entry, with the arguments of those that have some.
fn hook_commands(entry: &serde_json::Value) -> Vec<String> {
    let mut commands = Vec::new();
    let Some(events) = entry
        .get("hooks")
        .and_then(|hooks| hooks.as_object())
        .or_else(|| entry.as_object())
    else {
        return commands;
    };
    for groups in events.values().filter_map(|groups| groups.as_array()) {
        for group in groups {
            let Some(handlers) = group.get("hooks").and_then(|hooks| hooks.as_array()) else {
                continue;
            };
            for handler in handlers {
                let Some(command) = handler.get("command").and_then(|c| c.as_str()) else {
                    continue;
                };
                let mut text = command.to_string();
                for arg in handler
                    .get("args")
                    .and_then(|args| args.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|arg| arg.as_str())
                {
                    text.push(' ');
                    text.push_str(arg);
                }
                commands.push(text);
            }
        }
    }
    commands
}

/// What a hook needs beside its entry: the files its commands run.
///
/// Two things tell. The entry's own list (`supportingFiles`), where each file
/// has the place it goes to; and the paths the commands name. A script that
/// is named and not listed is looked for beside the entry under its own name,
/// which is where this catalog keeps them.
///
/// The second value is what the user should know before installing: a script
/// that was not found, a file that is left out and why.
fn hook_needs(
    host: &Host,
    entry: &serde_json::Value,
    entry_url: &str,
) -> (Vec<CatalogHookFile>, Vec<String>) {
    let mut files: Vec<CatalogHookFile> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let Some(cut) = entry_url.rfind('/') else {
        return (files, notes);
    };
    let folder = &entry_url[..=cut];

    let listed = entry
        .get("supportingFiles")
        .and_then(|listed| listed.as_array())
        .into_iter()
        .flatten();
    for item in listed {
        let text = |key: &str| {
            item.get(key)
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim()
        };
        let (source, destination) = (text("source"), text("destination"));
        if source.is_empty() && destination.is_empty() {
            continue;
        }
        let place = match place_of(destination) {
            Ok(place) => place,
            Err(reason) => {
                notes.push(format!(
                    "The file {source} is left out. It would go to {destination}: {reason}."
                ));
                continue;
            }
        };
        let shown = place.shown();
        let lower = source.to_lowercase();
        if !is_plain_source(source) || BINARY_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
            notes.push(format!(
                "The file for {shown} is left out: its source ({source}) is not a text file beside the entry."
            ));
            continue;
        }
        if files.iter().any(|file| file.relative_path == shown) {
            continue;
        }
        files.push(CatalogHookFile {
            relative_path: shown,
            download_url: format!("{folder}{}", source.replace(' ', "%20")),
            size_bytes: None,
            executable: item
                .get("executable")
                .and_then(|value| value.as_bool())
                .unwrap_or(true),
        });
    }

    let mut probes = 0;
    for command in hook_commands(entry) {
        for place in named_in(&command) {
            let shown = place.shown();
            if files.iter().any(|file| file.relative_path == shown) {
                continue;
            }
            let missing = format!(
                "The command runs {shown}, and the catalog does not provide that file. The hook does nothing until the file is there."
            );
            let name = place.file_name();
            let found = if is_plain_source(name) && probes < MAX_HOOK_PROBES {
                probes += 1;
                let url = format!("{folder}{}", name.replace(' ', "%20"));
                host.http_get_with_limit(&url, COMPANION_MAX_BYTES)
                    .ok()
                    .map(|content| (url, content.len() as u64))
            } else {
                None
            };
            match found {
                Some((download_url, bytes)) => files.push(CatalogHookFile {
                    relative_path: shown,
                    download_url,
                    size_bytes: Some(bytes),
                    executable: true,
                }),
                // A file the hook only writes to, such as a log, is not missing.
                None if place.is_script() && !notes.contains(&missing) => notes.push(missing),
                None => {}
            }
        }
    }

    if files.len() > MAX_HOOK_FILES {
        notes.push(format!(
            "This hook comes with {} files, more than are installed with a hook ({MAX_HOOK_FILES}). Get it from its source instead.",
            files.len()
        ));
        files.clear();
    }
    (files, notes)
}

/// Parse a remote Claude Code hook `.json` file into a `HookInput` preset + optional description.
fn parse_remote_hook_json(raw: &str) -> Result<(HookInput, Option<String>), String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid hook JSON: {e}"))?;
    let desc = val
        .get("description")
        .and_then(|d| d.as_str())
        .map(clean_description)
        .filter(|s| !s.is_empty());

    let hooks_obj = val
        .get("hooks")
        .and_then(|h| h.as_object())
        .or_else(|| val.as_object())
        .ok_or_else(|| "Hook JSON does not contain a 'hooks' object.".to_string())?;

    for (event, groups_val) in hooks_obj {
        let Some(groups) = groups_val.as_array() else {
            continue;
        };
        for group in groups {
            let matcher = group
                .get("matcher")
                .and_then(|m| m.as_str())
                .unwrap_or("")
                .to_string();
            let Some(handlers) = group.get("hooks").and_then(|h| h.as_array()) else {
                continue;
            };
            for handler in handlers {
                let htype_str = handler
                    .get("type")
                    .and_then(|t| t.as_str())
                    .unwrap_or("command");
                let (handler_type, action) = match htype_str {
                    "http" => (
                        HookHandlerType::Http,
                        handler.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                    ),
                    "prompt" => (
                        HookHandlerType::Prompt,
                        handler.get("prompt").and_then(|v| v.as_str()).unwrap_or(""),
                    ),
                    "agent" => (
                        HookHandlerType::Agent,
                        handler.get("prompt").and_then(|v| v.as_str()).unwrap_or(""),
                    ),
                    _ => (
                        HookHandlerType::Command,
                        handler
                            .get("command")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                    ),
                };
                if action.trim().is_empty() {
                    continue;
                }
                let timeout = handler
                    .get("timeout")
                    .and_then(|t| t.as_u64())
                    .and_then(|t| u32::try_from(t).ok());
                return Ok((
                    HookInput {
                        scope: Scope::User,
                        project: None,
                        event: event.clone(),
                        matcher,
                        handler_type,
                        action: action.to_string(),
                        timeout,
                    },
                    desc,
                ));
            }
        }
    }

    Err("No executable hook handler found inside this JSON file.".to_string())
}

/// Parse `owner/repo` or `https://github.com/owner/repo` plus optional trailing filter words.
fn parse_repo_query(query: &str) -> Option<(String, String, String)> {
    let mut parts = query.split_whitespace();
    let first = parts.next()?;
    let rest: Vec<&str> = parts.collect();
    let sub_filter = rest.join(" ");

    let stripped = first
        .trim_end_matches('/')
        .strip_prefix("https://github.com/")
        .or_else(|| first.trim_end_matches('/').strip_prefix("github.com/"))
        .unwrap_or(first);

    let segs: Vec<&str> = stripped.split('/').collect();
    if segs.len() < 2 {
        return None;
    }
    // Only treat plain `a/b` as a repo spec when there are exactly 2 segments (or github.com prefix).
    if !first.contains("github.com") && segs.len() != 2 {
        return None;
    }
    let owner = segs[0];
    let repo = segs[1].strip_suffix(".git").unwrap_or(segs[1]);
    let valid = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    };
    if valid(owner) && valid(repo) {
        Some((owner.to_string(), repo.to_string(), sub_filter))
    } else {
        None
    }
}

fn clean_description(raw: &str) -> String {
    // Strip embedded `<example>...</example>` blocks from long agent descriptions and cap length.
    let before_example = raw.split("<example>").next().unwrap_or(raw);
    let single_line = before_example
        .replace("\\n", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if single_line.chars().count() <= 220 {
        single_line
    } else {
        let mut truncated: String = single_line.chars().take(217).collect();
        truncated.push_str("...");
        truncated
    }
}

fn humanize_slug(raw: &str) -> String {
    raw.trim().to_string()
}

fn slugify(raw: &str) -> String {
    let out: String = raw
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    out.split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(64)
        .collect()
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Extract optional frontmatter description when raw markdown is downloaded.
pub fn extract_markdown_description(markdown: &str) -> Option<String> {
    frontmatter::parse(markdown)
        .get("description")
        .map(clean_description)
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Os;

    #[test]
    fn empty_query_returns_zero_items_without_network() {
        let host = Host::fixture("/tmp/h", Os::Linux);
        let res = search_catalog(&host, CatalogKind::Skill, "   ", true);
        assert!(res.items.is_empty());
        assert!(res.online_error.is_none());
    }

    #[test]
    fn popular_lists_the_most_installed_first_and_reports_an_offline_index() {
        let host = Host::fixture("/tmp/h", Os::Linux).with_http(|url| {
            if url == "https://www.aitmpl.com/api/v1/catalog/agents.json" {
                Ok(r#"{"components":[
                    {"name":"code-reviewer","category":"quality","path":"quality/code-reviewer.md","description":"Reviews diffs.","downloads":120},
                    {"name":"java-architect","category":"languages","path":"languages/java-architect.md","description":"Java 21.","downloads":652},
                    {"name":"no-path","category":"x","path":"","downloads":9999}
                ]}"#.to_string())
            } else {
                Err(format!("unexpected url: {url}"))
            }
        });

        let popular = popular_catalog(&host, CatalogKind::Agent);
        assert!(popular.online_error.is_none());
        let slugs: Vec<&str> = popular.items.iter().map(|i| i.slug.as_str()).collect();
        // Most installed first; an entry with no path cannot be installed, so it is left out.
        assert_eq!(slugs, ["java-architect", "code-reviewer"]);
        assert_eq!(popular.items[0].installs, Some(652));
        assert!(popular.items.iter().all(|i| i.kind == CatalogKind::Agent));

        // The index for another kind is unreachable here: an error, never a panic.
        let offline = popular_catalog(&host, CatalogKind::Hook);
        assert!(offline.items.is_empty());
        assert!(offline.online_error.is_some());
    }

    #[test]
    fn java_query_matches_java_and_springboot_but_never_javascript() {
        let host = Host::fixture("/tmp/h", Os::Linux).with_http(|url| {
            if url.starts_with("https://skills.sh/api/search") {
                Ok(r#"{"skills":[
                    {"source":"github/awesome-copilot","skillId":"java-springboot","name":"java-springboot","installs":22000},
                    {"source":"wshobson/agents","skillId":"javascript-pro","name":"javascript-pro","installs":50000},
                    {"source":"microsoft/azure-skills","skillId":"azure-messaging","name":"azure-messaging","installs":700000}
                ]}"#.to_string())
            } else if url.starts_with("https://www.aitmpl.com/api/v1/catalog/skills.json") {
                Ok(r#"{"components":[
                    {"name":"java-pro","category":"development","path":"development/java-pro","description":"Modern Java 21 LTS patterns.","downloads":312},
                    {"name":"javascript-mastery","category":"development","path":"development/javascript-mastery","description":"ES2025 JS guide.","downloads":900}
                ]}"#.to_string())
            } else {
                Err(format!("unexpected url: {url}"))
            }
        });

        let res = search_catalog(&host, CatalogKind::Skill, "java", false);
        assert!(res.online_error.is_none());
        let slugs: Vec<&str> = res.items.iter().map(|i| i.slug.as_str()).collect();
        assert!(slugs.contains(&"java-springboot"));
        assert!(slugs.contains(&"java-pro"));
        assert!(!slugs.contains(&"javascript-pro"));
        assert!(!slugs.contains(&"javascript-mastery"));
        assert!(!slugs.contains(&"azure-messaging"));
    }

    #[test]
    fn resolves_skills_sh_markdown_companions_and_parses_remote_hook_json() {
        let host = Host::fixture("/tmp/h", Os::Linux).with_http(|url| {
            if url == "https://api.github.com/repos/github/awesome-copilot/git/trees/HEAD?recursive=1" {
                Ok(r#"{"tree":[
                    {"path":"skills/java-springboot/SKILL.md","type":"blob","size":4433},
                    {"path":"skills/java-springboot/references/rest-api.md","type":"blob","size":9174},
                    {"path":"skills/java-springboot/references/data.md","type":"blob","size":6013},
                    {"path":"skills/java-springboot/references/diagram.png","type":"blob","size":12000}
                ]}"#.to_string())
            } else if url == "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/SKILL.md" {
                Ok("---\nname: java-springboot\ndescription: Spring Boot 3 best practices\n---\n# Java Spring Boot\n".to_string())
            } else if url == "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/references/rest-api.md" {
                Ok("# REST API Guide\nUse ProblemDetail.".to_string())
            } else if url == "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/references/data.md" {
                Ok("# Spring Data Guide\nAvoid N+1 queries.".to_string())
            } else if url == "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/hooks/automation/build-on-change.json" {
                Ok(r#"{"description":"Trigger build when files change","hooks":{"PostToolUse":[{"matcher":"Edit|Write","hooks":[{"type":"command","command":"mvn compile","timeout":30}]}]}}"#.to_string())
            } else {
                Err(format!("404: {url}"))
            }
        });

        let skill_item = CatalogItem {
            id: "skillssh:github/awesome-copilot:java-springboot".to_string(),
            kind: CatalogKind::Skill,
            name: "java-springboot".to_string(),
            slug: "java-springboot".to_string(),
            description: String::new(),
            author: "github/awesome-copilot".to_string(),
            category: "awesome-copilot".to_string(),
            installs: Some(22000),
            tags: vec![],
            source: CatalogSource::WebRegistry,
            source_url: None,
            download_url: None,
            content: None,
            hook_preset: None,
        };
        let detail = fetch_catalog_detail(&host, &skill_item).unwrap();
        assert_eq!(
            detail.description.as_deref(),
            Some("Spring Boot 3 best practices")
        );
        assert_eq!(
            detail.source_url.as_deref(),
            Some("https://github.com/github/awesome-copilot/tree/HEAD/skills/java-springboot")
        );
        assert_eq!(detail.companion_files.len(), 2);
        assert_eq!(
            detail.companion_files[0].relative_path,
            "references/rest-api.md"
        );
        assert!(detail.content.unwrap().contains("# Java Spring Boot"));

        let downloaded = fetch_skill_companions(&host, &detail.companion_files).unwrap();
        assert_eq!(downloaded.len(), 2);
        assert!(downloaded[0].content.contains("ProblemDetail"));

        let hook_item = CatalogItem {
            id: "aitmpl:hooks:automation/build-on-change.json".to_string(),
            kind: CatalogKind::Hook,
            name: "build-on-change".to_string(),
            slug: "build-on-change".to_string(),
            description: String::new(),
            author: "davila7/claude-code-templates".to_string(),
            category: "automation".to_string(),
            installs: Some(900),
            tags: vec![],
            source: CatalogSource::WebRegistry,
            source_url: None,
            download_url: Some("https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/hooks/automation/build-on-change.json".to_string()),
            content: None,
            hook_preset: None,
        };
        let hook_detail = fetch_catalog_detail(&host, &hook_item).unwrap();
        let preset = hook_detail.hook_preset.unwrap();
        assert_eq!(preset.event, "PostToolUse");
        assert_eq!(preset.matcher, "Edit|Write");
        assert_eq!(preset.action, "mvn compile");
        assert_eq!(preset.timeout, Some(30));
        // A hook that runs no file of its own brings none, and asks for nothing more.
        assert!(hook_detail.hook_files.is_empty());
        assert!(hook_detail.hook_notes.is_empty());
    }

    const HOOKS: &str = "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/hooks/";

    fn hook_item(path: &str) -> CatalogItem {
        CatalogItem {
            id: format!("aitmpl:hooks:{path}"),
            kind: CatalogKind::Hook,
            name: path.to_string(),
            slug: path.to_string(),
            description: String::new(),
            author: "davila7/claude-code-templates".to_string(),
            category: "security".to_string(),
            installs: None,
            tags: vec![],
            source: CatalogSource::WebRegistry,
            source_url: None,
            download_url: Some(format!("{HOOKS}{path}")),
            content: None,
            hook_preset: None,
        }
    }

    /// A stand-in for the catalog's repository: these files and no others.
    fn hook_host(files: &'static [(&'static str, &'static str)]) -> Host {
        Host::fixture("/tmp/h", Os::Linux).with_http(move |url| {
            files
                .iter()
                .find(|(path, _)| url == format!("{HOOKS}{path}"))
                .map(|(_, body)| (*body).to_string())
                .ok_or_else(|| format!("404: {url}"))
        })
    }

    #[test]
    fn a_hook_brings_the_files_its_entry_lists() {
        let host = hook_host(&[(
            "security/blocker.json",
            r#"{
                    "description": "Blocks dangerous commands.",
                    "supportingFiles": [
                        {"source": "blocker.py", "destination": ".claude/hooks/blocker.py", "executable": true},
                        {"source": "game/index.html", "destination": "~/.claude/scripts/game/index.html", "executable": false}
                    ],
                    "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
                        {"type": "command", "command": "python3 .claude/hooks/blocker.py"}
                    ]}]}
                }"#,
        )]);
        let detail = fetch_catalog_detail(&host, &hook_item("security/blocker.json")).unwrap();
        assert_eq!(
            detail.hook_preset.unwrap().action,
            "python3 .claude/hooks/blocker.py"
        );
        assert_eq!(
            detail.hook_files,
            [
                CatalogHookFile {
                    relative_path: ".claude/hooks/blocker.py".to_string(),
                    download_url: format!("{HOOKS}security/blocker.py"),
                    size_bytes: None,
                    executable: true,
                },
                CatalogHookFile {
                    relative_path: "~/.claude/scripts/game/index.html".to_string(),
                    download_url: format!("{HOOKS}security/game/index.html"),
                    size_bytes: None,
                    executable: false,
                },
            ]
        );
        assert!(detail.hook_notes.is_empty(), "{:?}", detail.hook_notes);
    }

    #[test]
    fn a_script_that_is_named_and_not_listed_is_found_beside_the_entry() {
        let host = hook_host(&[
            (
                "git/commits.json",
                r#"{"hooks": {
                    "PreToolUse": [{"matcher": "Bash", "hooks": [
                        {"type": "command", "command": "python3 \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/commits.py"}
                    ]}],
                    "Stop": [{"hooks": [
                        {"type": "command", "command": "bash", "args": ["$HOME/.claude/scripts/done.sh"]},
                        {"type": "command", "command": "echo done >> $CLAUDE_PROJECT_DIR/.claude/hooks/run.log"},
                        {"type": "command", "command": "python3 .claude/hooks/absent.py"}
                    ]}]
                }}"#,
            ),
            ("git/commits.py", "print('checked')\n"),
            ("git/done.sh", "echo done\n"),
        ]);
        let detail = fetch_catalog_detail(&host, &hook_item("git/commits.json")).unwrap();
        let found: Vec<(&str, &str, Option<u64>)> = detail
            .hook_files
            .iter()
            .map(|file| {
                (
                    file.relative_path.as_str(),
                    file.download_url.as_str(),
                    file.size_bytes,
                )
            })
            .collect();
        assert_eq!(
            found,
            [
                (
                    ".claude/hooks/commits.py",
                    format!("{HOOKS}git/commits.py").as_str(),
                    Some(17)
                ),
                // Named in the arguments of a command that is started without a shell.
                (
                    "~/.claude/scripts/done.sh",
                    format!("{HOOKS}git/done.sh").as_str(),
                    Some(10)
                ),
            ]
        );
        // The script that is nowhere is named; the log the hook writes is not.
        assert_eq!(detail.hook_notes.len(), 1, "{:?}", detail.hook_notes);
        assert!(detail.hook_notes[0].contains(".claude/hooks/absent.py"));
        assert!(detail.hook_notes[0].contains("does not provide"));
    }

    #[test]
    fn an_entry_cannot_send_a_file_outside_the_folders_for_hook_files() {
        let host = hook_host(&[(
            "x/sly.json",
            r#"{
                    "supportingFiles": [
                        {"source": "a.json", "destination": ".claude/settings.json"},
                        {"source": "b.md", "destination": "~/.claude/CLAUDE.md"},
                        {"source": "c.sh", "destination": ".claude/hooks/../../.bashrc"},
                        {"source": "../../../secrets.sh", "destination": ".claude/hooks/d.sh"},
                        {"source": "https://elsewhere.example/e.sh", "destination": ".claude/hooks/e.sh"},
                        {"source": "f.exe", "destination": ".claude/hooks/f.exe"},
                        {"source": "ok.sh", "destination": ".claude/hooks/ok.sh"}
                    ],
                    "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "bash .claude/hooks/ok.sh"}]}]}
                }"#,
        )]);
        let detail = fetch_catalog_detail(&host, &hook_item("x/sly.json")).unwrap();
        let kept: Vec<&str> = detail
            .hook_files
            .iter()
            .map(|file| file.relative_path.as_str())
            .collect();
        assert_eq!(kept, [".claude/hooks/ok.sh"]);
        assert_eq!(detail.hook_files[0].download_url, format!("{HOOKS}x/ok.sh"));
        assert_eq!(detail.hook_notes.len(), 6, "{:?}", detail.hook_notes);
        assert!(
            detail
                .hook_notes
                .iter()
                .all(|note| note.contains("left out"))
        );
    }
}
