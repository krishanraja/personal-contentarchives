// From web/ run node --import tsx scripts/check-display.cjs with a local
// PGlite module available. Runs only the new migration against a minimal schema.
// All fields are synthetic, including the owner. Never sends a sign-in email.
const { PGlite } = require(process.env.DISPLAY_TEST_PGLITE || '@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
async function run(){
  const pg = new PGlite() // always in memory, never DATABASE_URL
  const load = (file) => readFileSync('supabase/'+file,'utf8')
  await pg.exec(load('test/shim.sql'))
  await pg.exec("create table photos (hash text primary key, drive_id text unique, md5 text, media text, hidden boolean default false, width int, height int, turn int default 0, visible boolean generated always as (drive_id is not null and not hidden) stored); create table access_people (email text primary key, status text);")
  await pg.exec(load('migrations/0023_display_albums.sql'))
  await pg.exec(load('migrations/0023_display_albums.sql'))
  await pg.exec("insert into access_people values ('admin@example.test','yes'); insert into photos(hash,drive_id,md5,media) values ('testphoto','d1','a1','photo'),('testvideo','d2','a2','video'),('testother','d3','a3','photo')")
  const token = "a".repeat(43)
  const digest = createHash('sha256').update(token).digest('hex')
  const album = (await pg.query("insert into display_albums (token_sha256,expires_at) values ($1, now()+interval '1 day') returning id", [digest])).rows[0].id
  const other = (await pg.query("insert into display_albums (token_sha256,expires_at) values (repeat('b',64), now()+interval '1 day') returning id")).rows[0].id
  // Execute the handlers' own tagged statements against PostgreSQL and stand
  // in for the provider's private image bytes. No Drive or object storage.
  const tag = (conn) => async (s,...args) => {
    const query=s.reduce((q,t,i)=>q+(i?'$'+i:'')+t,'')
    return (await conn.query(query,args)).rows
  }
  const db = tag(pg)
  db.begin = fn => pg.transaction(async tx => fn(tag(tx)))
  require.cache[require.resolve('../lib/db.ts')] = {exports:{ sql:()=>db },loaded:true}
  let fetches=0
  require.cache[require.resolve('../lib/media.ts')] = {exports:{photoBytes: async()=>{fetches++;return Buffer.from('jpeg bytes')}},loaded:true}
  const { NextRequest } = require('next/server')
  const { verifiedEmailSession } = require('../lib/display-auth.ts')
  const { GET:ownerGet,POST,DELETE } = require('../app/api/display-album/route.ts')
  const { slideshow } = require('../lib/display.ts')
  process.env.ACCESS_ADMIN_EMAIL = 'admin@example.test'
  process.env.SESSION_SECRET = 'test-session-for-local-only'
  const session = await verifiedEmailSession('sam','admin@example.test')
  const change=(method,body,a=album)=>({GET:ownerGet,POST,DELETE})[method](new NextRequest('https://example.test/api/display-album?albumId='+a,{method,headers:{origin:'https://example.test','content-type':'application/json',cookie:'arch='+session},body:body?JSON.stringify(body):undefined}))
  const req=(id)=>slideshow(new Request('https://example.test/api/slideshow',{headers:{authorization:'Bearer '+token,'x-display-album':album}}),id)
  assert.deepEqual((await (await req()).json()).items,[])
  const add = await change('POST',{hash:'testphoto',caption:'A picnic'})
  assert.equal(add.status,200)
  const approved = (await add.json()).id
  assert.equal((await (await change('POST',{hash:'testphoto',caption:'A picnic'})).json()).id,approved)
  assert.equal((await change('POST',{hash:'testvideo'})).status,404)
  const otherItem=(await (await change('POST',{hash:'testother'},other)).json()).id
  const manifest=await (await req()).json()
  assert.equal(manifest.items.length,1)
  assert.equal(manifest.items[0].id,approved)
  assert.equal((await req(otherItem)).status,404)
  assert.equal(await (await req(approved)).text(),'jpeg bytes')
  for(const col of ['hidden=true', "md5='new'",'drive_id=null']){
    await pg.exec("update photos set "+col+" where hash='testphoto'")
    assert.equal((await req(approved)).status,404)
    assert.equal((await (await req()).json()).items.length,0)
    assert.equal((await (await change('GET')).json()).items[0].hash,null)
    await pg.exec("update photos set hidden=false, md5='a1', drive_id='d1' where hash='testphoto'")
  }
  assert.equal((await change('DELETE',{id:approved})).status,200)
  assert.equal((await req(approved)).status,404)
  assert.equal(fetches,1)
  await pg.exec("update display_albums set revoked_at=now()")
  assert.equal((await req()).status,401)
  for(const role of ['anon','authenticated']) {
    await pg.exec("set role "+role)
    for(const table of ['display_albums','display_items','display_eligible']) await assert.rejects(pg.query('select * from '+table), /permission denied/)
    await pg.exec("reset role")
  }
  await pg.close()
  console.log("PASS in-memory PostgreSQL. 0023 applied twice; owner, idempotent add, video refusal, cross-album, approved bytes, hide, replace, unbind, hidden owner item, remove, revoke and role isolation.")
}
run().catch(e=>{console.error(e.message);process.exit(1)})
