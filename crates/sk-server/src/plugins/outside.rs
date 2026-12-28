//! What the modules that ask the network about plugins are given of the program: to read what is
//! installed and the settings that are for them, and to hand what they got to the shelf. Nothing
//! that comes from outside changes a switch, a permission, a file, a setting or a key
//! (docs/plugins.md, section 15, 18): with this in their hands they could not.
//!
//! The server in it is this module's alone. A method here that changes something of a plugin would
//! be the end of that rule.

use std::sync::Arc;

use sk_core::plugins::Installed;
use sk_core::plugins::manifest::Host;
use sk_core::plugins::shelf::Shelf;

use super::net::OwnPorts;
use super::shelf::{Fetching, LocalCatalog};
use super::updates::Updates;
use crate::app::Server;

#[derive(Clone)]
pub struct Outside(Arc<Server>);

impl Outside {
    pub fn of(server: &Arc<Server>) -> Outside {
        Outside(server.clone())
    }

    /// The installed plugins, to look at.
    pub fn installed(&self) -> Vec<Installed> {
        self.0.plugins.list().0
    }

    /// The switch over all plugins.
    pub fn on(&self) -> bool {
        self.0.plugins.on()
    }

    /// The program a plugin has to run in.
    pub fn host(&self) -> &Host {
        &self.0.plugins.host
    }

    /// Where what was fetched goes; it knows nothing of what is installed.
    pub fn shelf(&self) -> &Shelf {
        &self.0.plugins.shelf
    }

    pub fn updates(&self) -> &Updates {
        &self.0.plugin_host.updates
    }

    pub fn fetching(&self) -> &Fetching {
        &self.0.plugin_host.fetching
    }

    /// The program's own check for updates is on.
    pub fn update_check(&self) -> bool {
        self.0.settings.get_bool("general.update_check")
    }

    pub fn github_proxy(&self) -> String {
        self.0.settings.get_str("plugins.github_proxy")
    }

    pub fn local_repositories(&self) -> bool {
        self.0.config.local_repositories
    }

    pub fn local_proxy(&self) -> Option<&str> {
        self.0.config.local_proxy.as_deref()
    }

    pub fn local_catalog(&self) -> Option<&LocalCatalog> {
        self.0.config.local_catalog.as_ref()
    }

    pub fn own_ports(&self) -> OwnPorts {
        super::api::own_ports(&self.0)
    }

    /// Reads again what is shown of the plugins, and tells the windows.
    pub async fn show(&self) {
        let s = self.0.clone();
        let read = crate::compute::blocking(move || s.plugins.load(s.plugins.on()));
        read.await.ok();
        crate::handlers::plugins::changed(&self.0);
    }
}

#[cfg(test)]
mod tests {
    /// The modules that ask the network never see the server itself.
    #[test]
    fn what_fetches_has_only_this() {
        for (name, text) in [
            ("shelf.rs", include_str!("shelf.rs")),
            ("updates.rs", include_str!("updates.rs")),
            ("repo.rs", include_str!("repo.rs")),
        ] {
            let code = text.lines().filter(|l| !l.trim_start().starts_with("//"));
            let code = code.collect::<Vec<_>>().join("\n");
            assert!(code.contains("Outside"), "{name}");
            for not in [
                "Server",
                "handlers",
                "crate::app",
                "plugins::Plugins",
                "Outside(",
            ] {
                assert!(!code.contains(not), "{name}: {not}");
            }
        }
    }
}
