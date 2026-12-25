import Foundation
import SQLite3

// The live feed omits many older threads. Read only the rows needed by a
// search or explicitly selected by the user. No scan, migration or writes.
enum SessionHistory {
    static var directory: URL {
        Runtime.benchmark ? Bundle.main.bundleURL.appendingPathComponent("HistoryFixture") :
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".codex")
    }

    private static func lookup<T>(_ file:String,_ sql:String,_ ids:Set<String>,_ read:(OpaquePointer,String)->T?) -> [String:T] {
        guard !ids.isEmpty else{return [:]}
        var db:OpaquePointer?
        defer {sqlite3_close(db)}
        guard sqlite3_open_v2(directory.appendingPathComponent(file).path,&db,SQLITE_OPEN_READONLY,nil)==SQLITE_OK else{return [:]}
        var stmt:OpaquePointer?
        defer {sqlite3_finalize(stmt)}
        guard sqlite3_prepare_v2(db,sql,-1,&stmt,nil)==SQLITE_OK,let stmt else{return [:]}
        var result=[String:T]()
        for id in ids where UUID(uuidString:id) != nil {
            if Task.isCancelled {break}
            sqlite3_reset(stmt)
            guard sqlite3_bind_text(stmt,1,id,-1,unsafeBitCast(-1,to:sqlite3_destructor_type.self))==SQLITE_OK,
                  sqlite3_step(stmt)==SQLITE_ROW else{continue}
            result[id]=read(stmt,id)
        }
        return result
    }

    static func dates(_ ids:Set<String>)->[String:Double] {
        lookup("thread_history_1.sqlite","""
            SELECT coalesce(nullif(completed_at_ms,0),created_at_ms)
            FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage')
            ORDER BY rollout_ordinal DESC LIMIT 1
            """,ids){stmt,_ in
            let ms=sqlite3_column_double(stmt,0)
            return ms>0 ? ms:nil
        }
    }

    static func matchingMessages(_ query:String,_ ids:Set<String>)->[String:String] {
        lookup("thread_history_1.sqlite","""
            SELECT j.value FROM thread_items, json_tree(item_json) j
            WHERE thread_id=? AND item_type IN ('userMessage','agentMessage')
              AND j.key='text' AND j.type='text'
            ORDER BY rollout_ordinal DESC
            """,ids){stmt,_ in
            repeat {
                if Task.isCancelled {return nil}
                if let value=sqlite3_column_text(stmt,0).map({String(cString:$0)}),
                   let range=value.range(of:query,options:[.caseInsensitive,.diacriticInsensitive]) {
                    let start=value.index(range.lowerBound,offsetBy:-55,limitedBy:value.startIndex) ?? value.startIndex
                    return String(value[start...].prefix(220))
                }
            } while sqlite3_step(stmt)==SQLITE_ROW
            return nil
        }
    }

    static func origin(_ id:String)->MenuIndex.Row? {
        lookup("state_5.sqlite","SELECT cwd,project_id FROM threads WHERE id=?",[id]){s,key in
            MenuIndex.Row(id:key,name:nil,currentTask:nil,state:nil,hostId:nil,
                cwd:sqlite3_column_text(s,0).map{String(cString:$0)},
                projectId:sqlite3_column_text(s,1).map{String(cString:$0)},
                latestTaskCompletedAt:nil,latestMessageAt:nil,nativeActivityAt:nil,recencyAt:nil)
        }[id]
    }

    static func stored(_ ids:Set<String>)->[String:MenuIndex.Row] {
        let dates=dates(ids)
        return lookup("state_5.sqlite","""
            SELECT substr(coalesce(nullif(name,''),nullif(title,''),'Untitled session'),1,512),
                   substr(preview,1,512),cwd,project_id FROM threads WHERE id=?
            """,ids){s,id in
            func text(_ i:Int32)->String? {sqlite3_column_text(s,i).map{String(cString:$0)}}
            return MenuIndex.Row(id:id,name:text(0),currentTask:text(1),state:"stale",hostId:nil,
                cwd:text(2),projectId:text(3),latestTaskCompletedAt:nil,latestMessageAt:dates[id],nativeActivityAt:nil,recencyAt:nil)
        }
    }
}
