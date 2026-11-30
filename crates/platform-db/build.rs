//! Rebuild when a migration is added or changed: `sqlx::migrate!()` embeds
//! the files at compile time, and Cargo does not watch the folder otherwise.

fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
