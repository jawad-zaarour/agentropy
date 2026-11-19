//! One module per tool family. To add a tool, add a folder here that
//! implements [`crate::Provider`] and register it in [`crate::Registry::builtin`].

pub mod claude;
