// SKP_ACL=1：给应用自己的命令也声明权限清单（capabilities/acl.json 只给主窗口）。
// 不设时和 SpaceKnife 现在一样：自己的命令没有清单，本地页面默认都能调。
fn main() {
    println!("cargo:rerun-if-env-changed=SKP_ACL");
    let mut a = tauri_build::Attributes::new();
    let acl = std::env::var("SKP_ACL").as_deref() == Ok("1");
    println!("cargo:rustc-env=SKP_ACL_BUILT={}", if acl { "1" } else { "0" });
    if acl {
        a = a.app_manifest(tauri_build::AppManifest::new().commands(&[
            "probe_config", "probe_report", "canary", "backend_state", "pong",
        ]));
        std::fs::write("capabilities/acl.json", r#"{"identifier":"acl","windows":["main"],"webviews":["main"],"permissions":["allow-probe-config","allow-probe-report","allow-canary","allow-backend-state","allow-pong"]}"#).unwrap();
    } else {
        let _ = std::fs::remove_file("capabilities/acl.json");
    }
    tauri_build::try_build(a).unwrap();
}
