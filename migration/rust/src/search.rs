use crate::index::Result;
use regex::Regex;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Value as V};
use std::{collections::HashMap, path::Path, sync::LazyLock};

const ALIASES: &[(&str, &[&str])] = &[
    ("andriomeld", &["andromeld"]),
    ("退款", &["退费", "退票", "退还"]),
    ("退费", &["退款", "退票", "退还"]),
    ("携程", &["ctrip", "trip.com"]),
    ("ctrip", &["携程", "trip.com"]),
    ("支付", &["付款", "payment", "payments"]),
    ("订票", &["购票", "机票", "booking"]),
];
const COMMON:&str="session sessions about using check find please with the and for that this 问题 关于 一笔 那个 这个 我没 找到 帮我 通过 提供 检索 内容";
static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[a-z][a-z0-9.-]{2,}|[0-9]+(?:\.[0-9]+)?|\p{Han}{2,}").unwrap());
static AMOUNT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[0-9]{3,}多").unwrap());
static NUM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?-u:\b)[0-9]{3,}(?:\.[0-9]{1,2})?(?-u:\b)").unwrap());
fn unique(a: &mut Vec<String>, s: &str) {
    if !a.iter().any(|v| v == s) {
        a.push(s.into())
    }
}
fn terms(q: &str) -> Vec<String> {
    let lower = q.to_lowercase();
    let mut result = vec![];
    for w in WORD.find_iter(&lower).map(|m| m.as_str()) {
        if !w.is_ascii() && w.chars().count() > 4 {
            for c in w.chars().collect::<Vec<_>>().windows(3) {
                unique(&mut result, &c.iter().collect::<String>())
            }
        } else {
            unique(&mut result, w)
        }
    }
    for (k, _) in ALIASES {
        if lower.contains(k) {
            unique(&mut result, k)
        }
    }
    let amounts: Vec<_> = AMOUNT.find_iter(&lower).map(|m| m.as_str()).collect();
    for a in &amounts {
        unique(&mut result, a)
    }
    result.retain(|s| {
        !COMMON.split_whitespace().any(|x| s == x)
            && !(s.chars().all(|c| c.is_ascii_digit()) && amounts.iter().any(|x| x.starts_with(s)))
            && (s.is_ascii() || !ALIASES.iter().any(|(k, _)| s != k && s.contains(k)))
    });
    result.truncate(24);
    result
}
fn variants(s: &str) -> impl Iterator<Item = &str> {
    std::iter::once(s).chain(
        ALIASES
            .iter()
            .find(|(k, _)| *k == s)
            .into_iter()
            .flat_map(|(_, v)| v.iter().copied()),
    )
}
fn hit(lower: &str, t: &str) -> bool {
    if let Some(n) = t.strip_suffix('多').and_then(|n| n.parse::<f64>().ok()) {
        let max = n + 10f64.powi((n.to_string().len() as i32 - 1).max(1));
        return NUM
            .find_iter(lower)
            .any(|m| m.as_str().parse::<f64>().is_ok_and(|v| v >= n && v < max));
    }
    variants(t).any(|v| lower.contains(v))
}
fn count(s: &str, t: &[String]) -> usize {
    let l = s.to_lowercase();
    t.iter().filter(|w| hit(&l, w)).count()
}
fn cut(s: &str, start: usize, len: usize) -> String {
    // Match JS string offsets in UTF-16 units, including emoji.
    let mut chars = s.encode_utf16().skip(start);
    let mut v = if start > 0 {
        "…".into()
    } else {
        String::new()
    };
    v.push_str(&String::from_utf16_lossy(
        &chars.by_ref().take(len).collect::<Vec<_>>(),
    ));
    if chars.next().is_some() {
        v.push('…')
    }
    v
}
fn excerpt(s: &str, terms: &[String]) -> (String, usize) {
    let l = s.to_lowercase();
    let mut points = vec![];
    for t in terms {
        if AMOUNT.is_match(t) {
            points.extend(NUM.find_iter(&l).map(|m| m.start()))
        } else {
            points.extend(variants(t).filter_map(|v| l.find(v)))
        }
    }
    if points.is_empty() {
        points.push(0)
    }
    let mut best = None;
    for p in points {
        let start = l[..p].encode_utf16().count().saturating_sub(55);
        let text = cut(s, start, 230);
        let score = count(&text, terms);
        if best.as_ref().is_none_or(|(_, n)| *n < score) {
            best = Some((text, score))
        }
        if score == terms.len() {
            break;
        }
    }
    best.unwrap()
}
#[derive(Clone)]
struct Passage {
    body: String,
    role: String,
    score: usize,
}
#[derive(Default)]
struct Item {
    title: String,
    path: String,
    matched: Vec<String>,
    updated: i64,
    top: Vec<Passage>,
    by_term: Vec<(String, Passage)>,
}
pub fn search(db: &Connection, q: &str) -> Result<Vec<V>> {
    let terms = terms(q);
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let mut patterns = vec![];
    for t in &terms {
        for v in variants(t) {
            if !AMOUNT.is_match(v) {
                unique(&mut patterns, &format!("%{v}%"))
            }
        }
    }
    let mut sql="SELECT m.body,m.role,f.id,f.title,f.path,f.mtime FROM messages m JOIN files f ON f.path=m.path".to_string();
    if !patterns.is_empty() {
        sql.push_str(" WHERE m.rowid IN (");
        sql.push_str(
            &vec!["SELECT rowid FROM message_fts WHERE body LIKE ?"; patterns.len()]
                .join(" UNION "),
        );
        sql.push(')')
    }
    let mut stmt = db.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(&patterns))?;
    let mut items = HashMap::<String, Item>::new();
    let mut ids = vec![];
    while let Some(row) = rows.next()? {
        let s: String = row.get(0)?;
        let l = s.to_lowercase();
        let hits: Vec<String> = terms.iter().filter(|t| hit(&l, t)).cloned().collect();
        if hits.is_empty() {
            continue;
        }
        let role: String = row.get(1)?;
        let id: String = row.get(2)?;
        let path: String = row.get(4)?;
        if !items.contains_key(&id) {
            ids.push(id.clone())
        }
        let a = items.entry(id).or_default();
        if a.title.is_empty() {
            a.title = row.get(3)?;
            if a.title.is_empty() {
                a.title = Path::new(&path)
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into()
            }
        }
        a.updated = a.updated.max(row.get::<_, f64>(5)? as i64 / 1000);
        let (body, n) = excerpt(&s, &hits);
        let bonus = usize::from(role == "user");
        let score = 4 * n + bonus;
        if a.top.first().is_none_or(|v| v.score < score) {
            a.path = path
        }
        if !a.top.iter().any(|x| x.body == body) {
            a.top.push(Passage {
                body: body.clone(),
                score,
                role: role.clone(),
            });
            a.top.sort_by_key(|x| std::cmp::Reverse(x.score));
            a.top.truncate(6)
        }
        for t in hits {
            unique(&mut a.matched, &t);
            let b = if hit(&body.to_lowercase(), &t) {
                body.clone()
            } else {
                excerpt(&s, std::slice::from_ref(&t)).0
            };
            let pass = Passage {
                score: count(&b, &terms) * 4 + bonus,
                body: b,
                role: role.clone(),
            };
            if let Some((_, p)) = a.by_term.iter_mut().find(|(x, _)| x == &t) {
                if p.score < pass.score {
                    *p = pass
                }
            } else {
                a.by_term.push((t, pass))
            }
        }
    }
    let mut out = vec![];
    for id in ids {
        let a = items.remove(&id).unwrap();
        let score = a.matched.len() * 40 + a.top[0].score * 3;
        let snippet = a.top[0].body.clone();
        let mut pool = a.top;
        for (_, v) in a.by_term {
            if let Some(p) = pool.iter_mut().find(|p| p.body == v.body) {
                *p = v
            } else {
                pool.push(v)
            }
        }
        let mut remaining = terms.clone();
        let mut passages = vec![];
        while !pool.is_empty() && passages.len() < 3 {
            pool.sort_by_cached_key(|p| std::cmp::Reverse((count(&p.body, &remaining), p.score)));
            let p = pool.remove(0);
            remaining.retain(|t| !hit(&p.body.to_lowercase(), t));
            passages.push(json!({"role":p.role,"text":p.body}))
        }
        let value = if score % 4 == 0 {
            json!(score / 4)
        } else {
            json!(score as f64 / 4.)
        };
        out.push((score,a.updated,json!({"id":id,"path":a.path,"title":a.title,"snippet":snippet,"passages":passages,"matched":a.matched,"score":value,"updatedAt":a.updated})))
    }
    out.sort_by_key(|(score, time, _)| std::cmp::Reverse((*score, *time)));
    Ok(out.into_iter().take(30).map(|x| x.2).collect())
}

pub fn preview(db: &Connection, id: &str, q: &str, anchor: &str) -> Result<V> {
    if id.len() != 36 || crate::rollout::rollout_id(Path::new(id)) != Some(id) {
        return Err("Invalid session ID".into());
    }
    let Some((path, title)) = db
        .query_row(
            "SELECT path,title FROM files WHERE id=? AND internal=0 ORDER BY mtime DESC LIMIT 1",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Ok(V::Null);
    };
    let total: i64 = db.query_row("SELECT count(*) FROM messages WHERE path=?", [&path], |r| {
        r.get(0)
    })?;
    let literal: String = anchor.trim_matches('…').trim().chars().take(160).collect();
    let mut keys = vec![];
    for m in Regex::new(r"[a-z0-9][a-z0-9._-]+|\p{Han}{2,}")?.find_iter(&q.to_lowercase()) {
        unique(&mut keys, m.as_str())
    }
    keys.truncate(12);
    let mut hit: Option<i64> = if literal.is_empty() {
        None
    } else {
        db.query_row("SELECT rowid FROM messages WHERE path=? AND instr(body,?)>0 ORDER BY rowid DESC LIMIT 1",params![path,literal],|r|r.get(0)).optional()?
    };
    if hit.is_none() {
        let mut stmt =
            db.prepare("SELECT rowid,body,role FROM messages WHERE path=? ORDER BY rowid DESC")?;
        let mut rows = stmt.query([&path])?;
        let mut best = 0;
        let mut n = 0;
        while let Some(r) = rows.next()? {
            if hit.is_none() {
                hit = Some(r.get(0)?)
            }
            if keys.is_empty() {
                break;
            }
            let s = r.get::<_, String>(1)?.to_lowercase();
            let points = keys.iter().filter(|k| s.contains(*k)).count();
            if points > 0 {
                let score = points * 10 + usize::from(r.get::<_, String>(2)? == "user");
                if score > best {
                    best = score;
                    hit = Some(r.get(0)?)
                }
                n += 1;
                if n >= 300 {
                    break;
                }
            }
        }
    }
    let mut messages = vec![];
    if let Some(h) = hit {
        let mut stmt=db.prepare("SELECT rowid,role,body FROM messages WHERE path=?1 AND rowid IN (SELECT rowid FROM messages WHERE path=?1 AND rowid<?2 ORDER BY rowid DESC LIMIT 2) UNION ALL SELECT rowid,role,body FROM (SELECT rowid,role,body FROM messages WHERE path=?1 AND rowid>=?2 ORDER BY rowid LIMIT 3) ORDER BY rowid")?;
        let mut rows = stmt.query(params![path, h])?;
        while let Some(r) = rows.next()? {
            let i: i64 = r.get(0)?;
            let role: String = r.get(1)?;
            let s: String = r.get(2)?;
            let low = s.to_lowercase();
            let pos = keys
                .iter()
                .chain(std::iter::once(&literal.to_lowercase()))
                .filter(|k| !k.is_empty())
                .filter_map(|k| low.find(k))
                .min()
                .unwrap_or(0);
            let start = if i == h {
                low[..pos].encode_utf16().count().saturating_sub(300)
            } else {
                0
            };
            let len = if i == h { 2400 } else { 1600 };
            messages.push(json!({"id":i,"role":role,"text":cut(&s,start,len),"truncated":start>0||s.encode_utf16().count()>len,"isMatch":i==h}))
        }
    }
    Ok(json!({"title":title,"totalMessages":total,"messages":messages}))
}
