mod activation;
mod ai;
mod alerts;
mod host;
mod http;
mod index;
mod legacy;
mod live;
mod native;
mod normalize;
mod optional;
mod remote;
mod rollout;
mod runtime;
mod search;
mod services;
mod sessions;
mod sftp;
mod store;
mod tools;
mod views;
mod watch;
use std::{
    env,
    io::{self, BufRead},
    path::Path,
};
fn main() -> index::Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    match args.first().map(String::as_str) {
        Some("simulate") => runtime::simulate()?,
        Some("jujian") => services::jujian(4318)?,
        Some("jujian-test") => services::jujian(0)?,
        Some("worker") if args.len() == 1 => native::worker(false)?,
        Some("fixture-worker") if args.len() == 1 => native::worker(true)?,
        Some("empty-probe") if args.len() == 2 => runtime::empty_probe(Path::new(&args[1]))?,
        Some("serve" | "shadow") if args.len() == 1 => host::start(args[0] == "shadow")?,
        Some("serve-fixture") if args.len() == 2 => http::serve(Path::new(&args[1]))?,
        Some("store-fixture") if args.len() == 2 => {
            let req = serde_json::from_reader(io::stdin().lock())?;
            println!("{}", store::rehearse(Path::new(&args[1]), &req)?);
        }
        Some("remote-replay") => {
            let mut catalog = remote::Catalog::default();
            for l in io::stdin().lock().lines() {
                let v: serde_json::Value = serde_json::from_str(&l?)?;
                println!("{}", catalog.merge(&v["state"], &v["updates"]));
            }
        }
        Some("remote-fetch") if args.len() == 2 => println!("{}", remote::fetch(&args[1])?["threads"]),
        Some("remote-watch") if args.len() == 2 => remote::watch(&args[1], |event| {
            println!("{event}");
            Ok(())
        })?,
        Some("observe") if args.len() == 3 => {
            let state = serde_json::from_str(&args[2])?;
            remote::supervise(state)?;
            watch::run(Path::new(&args[1]), &[])?;
        }
        Some("index") if args.len() >= 3 => {
            let mut db = index::open(Path::new(&args[1]))?;
            let (files, bytes, revision) = index::refresh(
                &mut db,
                &args[2..].iter().map(Into::into).collect::<Vec<_>>(),
            )?;
            println!(
                "{}",
                serde_json::json!({"files":files,"bytes":bytes,"revision":revision})
            );
        }
        Some("search") if args.len() == 3 => {
            let db = index::open(Path::new(&args[1]))?;
            println!(
                "{}",
                serde_json::to_string(&search::search(&db, &args[2])?)?
            );
        }
        Some("preview") if args.len() == 5 => {
            let db = index::open(Path::new(&args[1]))?;
            println!("{}", search::preview(&db, &args[2], &args[3], &args[4])?);
        }
        Some("watch") if args.len() >= 2 => watch::run(Path::new(&args[1]), &args[2..])?,
        Some("parse") => {
            for file in &args[1..] {
                println!("{}", rollout::Cursor::default().read(Path::new(file))?)
            }
        }
        Some("follow") if args.len() == 2 => {
            let mut c = rollout::Cursor::default();
            for l in io::stdin().lock().lines() {
                l?;
                println!("{}", c.read(Path::new(&args[1]))?)
            }
        }
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "parse FILE... | follow FILE | watch DIR",
            )
            .into())
        }
    }
    Ok(())
}
