// Run with PGLITE pointing to the installed @electric-sql/pglite package.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { PGlite } = require(process.env.PGLITE || "@electric-sql/pglite");

async function check() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema storage;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table storage.buckets(
      id text primary key, name text, public boolean, file_size_limit integer, allowed_mime_types text[]
    );
    create table storage.objects(bucket_id text, name text, metadata jsonb, primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated;
    grant select on storage.objects to anon,authenticated;
    grant insert,delete on storage.objects to authenticated;
  `);
  await db.exec(fs.readFileSync("file-library/schema.sql", "utf8"));
  const id = "86dd00e2-e494-4f97-9db3-45d20555c9fa";
  const categoryId = "51000000-0000-4000-8000-000000000001";
  const key = "b79934ac-e0c5-48b0-9cc2-05842ec3cbdf.pdf";
  await db.exec(`
    insert into auth.users values ('${id}');
    insert into private.file_library_admin(user_id) values ('${id}');
    set role anon;
  `);
  assert.equal((await db.query("select * from file_categories")).rows.length, 4);
  await assert.rejects(db.exec("insert into file_categories(name) values ('blocked')"), { code:"42501" });
  await assert.rejects(db.exec(`select publish_study_file('${key}','汉字.pdf','${categoryId}')`), { code:"42501" });
  await db.exec("set role authenticated");
  assert.equal((await db.query("select is_file_admin() as admin")).rows[0].admin, false);
  await assert.rejects(db.exec("insert into file_categories(name) values ('blocked')"), { code:"42501" });
  await assert.rejects(db.exec(`insert into storage.objects values ('study-files','${key}', '{}')`), { code:"42501" });
  await db.exec(`select set_config('request.jwt.claim.sub','${id}',false)`);
  assert.equal((await db.query("select is_file_admin() as admin")).rows[0].admin, true);
  await assert.rejects(db.exec(`select publish_study_file('${key}','汉字.pdf','${categoryId}')`), { code:"P0002" });
  await db.exec(`insert into storage.objects values ('study-files','${key}', '{}')`);
  assert.equal((await db.query("select * from storage.objects")).rows.length, 0);
  await assert.rejects(db.exec(`select publish_study_file('${key}','wrong.html','${categoryId}')`), { code:"22023" });
  await db.exec(`select publish_study_file('${key}','汉字.pdf','${categoryId}')`);
  await db.exec(`select publish_study_file('${key}','汉字.pdf','${categoryId}')`);
  assert.equal((await db.query("select * from study_files")).rows.length, 1);
  await db.exec("insert into file_categories(name) values ('复习')");
  await db.exec("update study_files set category_id=(select id from file_categories where name='复习')");
  await assert.rejects(db.exec(`select publish_study_preview('${key}',1)`), {code:"P0002"});
  await db.exec(`insert into storage.objects values ('study-previews','${key}/1.webp','{}')`);
  assert.equal((await db.query("select count(*) from storage.objects")).rows[0].count,2);
  await db.exec("set role anon");
  assert.deepEqual((await db.query("select name from storage.objects")).rows,[]);
  await db.exec("set role authenticated");
  await db.exec(`select publish_study_preview('${key}',1)`);
  await db.exec("set role anon");
  assert.deepEqual((await db.query("select name from storage.objects")).rows,[{name:key+"/1.webp"}]);
  assert.equal((await db.query("select original_name from study_files")).rows[0].original_name, "汉字.pdf");
  await assert.rejects(db.exec("update study_files set category_id=category_id"), { code:"42501" });
  await db.exec("set role authenticated; select set_config('request.jwt.claim.sub','',false)");
  const rows = await db.query(`update study_files set category_id='${categoryId}' returning *`);
  assert.equal(rows.rows.length, 0);
  assert.equal((await db.query("delete from study_files returning *")).rows.length,0);
  assert.equal((await db.query("delete from storage.objects returning *")).rows.length,0);
  await db.exec(`select set_config('request.jwt.claim.sub','${id}',false)`);
  assert.equal((await db.query("delete from storage.objects returning *")).rows.length,2);
  assert.equal((await db.query("delete from study_files returning *")).rows.length,1);
  await db.close();
  console.log("PASS PostgreSQL schema, owner-only writes, unpublished storage, private originals and public preview policy, and idempotent publication.");
}
check().catch(error => { console.error(error); process.exitCode = 1; });
