//! agentropy-core: discovers what AI coding assistants keep on this machine.
//!
//! Everything here is UI-free. The desktop shell (`src-tauri`) is a thin layer
//! over [`scan_all`] and [`Provider::read`].
//!
//! Design rules:
//! - One tool family is one [`Provider`]. Providers only read. They describe a
//!   change as a [`safety::ChangePlan`]; the [`safety::Executor`] is the only
//!   writer, and in this milestone it refuses every write.
//! - Providers reach the machine through a [`Host`], so tests can point them at
//!   a fixture folder on any operating system.
//! - A scan never fails as a whole: problems become [`Diagnostic`]s.

mod frontmatter;
mod fsutil;
pub mod host;
pub mod inventory;
pub mod mask;
pub mod model;
pub mod paths;
pub mod provider;
pub mod providers;
pub mod safety;

pub use host::{Host, HostError, Os, ReadError};
pub use inventory::{Inventory, KindCount, ProviderReport, scan_all};
pub use model::*;
pub use provider::{Provider, Registry};
