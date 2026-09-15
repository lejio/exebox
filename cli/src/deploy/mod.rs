//! Project deploy helpers: config, runtime detect, sync, guest bootstrap.

pub mod config;
pub mod detect;
pub mod guest_runtime;
pub mod sync;

pub use config::{load_deploy_file, merge_deploy_plan, DeployFile, DeployPlan};
pub use detect::{detect_project, DetectedRuntime, ProjectKind};
pub use guest_runtime::{bootstrap_node, build_and_run, health_check_local};
pub use sync::sync_project;
