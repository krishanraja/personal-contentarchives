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
  // Keep synthetic membership mutable so the last name can disappear mid-read.
  await pg.exec('create table photo_people (hash text, name text)')
  const nameKey = load('migrations/0007_consensus.sql').match(/create or replace function name_key\(t text\)[\s\S]*?\$\$;/)
  assert.ok(nameKey)
  await pg.exec(nameKey[0])
  await pg.exec("create table photos (hash text primary key, drive_id text unique, md5 text, media text, hidden boolean default false, width int, height int, turn int default 0, visible boolean generated always as (drive_id is not null and not hidden) stored); create table access_people (email text primary key, status text);")
  await pg.exec(load('migrations/0023_display_albums.sql'))
  await pg.exec(load('migrations/0023_display_albums.sql'))
  await pg.exec(load('migrations/0024_display_named_batches.sql'))
  await pg.exec(load('migrations/0024_display_named_batches.sql'))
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
  let fetches=0, onFetch=null
  require.cache[require.resolve('../lib/media.ts')] = {exports:{photoBytes: async()=>{fetches++;await onFetch?.();return Buffer.from('jpeg bytes')}},loaded:true}
  const { NextRequest } = require('next/server')
  const { verifiedEmailSession } = require('../lib/display-auth.ts')
  const { GET:ownerGet,POST,DELETE } = require('../app/api/display-album/route.ts')
  const { slideshow } = require('../lib/display.ts')
  process.env.ACCESS_ADMIN_EMAIL = 'admin@example.test'
  process.env.SESSION_SECRET = 'test-session-for-local-only'
  const session = await verifiedEmailSession('sam','admin@example.test')
  const change=(method,body,a=album)=>({GET:ownerGet,POST,DELETE})[method](new NextRequest('https://example.test/api/display-album?albumId='+a,{method,headers:{origin:'https://example.test','content-type':'application/json',cookie:'arch='+session},body:body?JSON.stringify(body):undefined}))
  const req=(id,headers={})=>slideshow(new Request('https://example.test/api/slideshow',{headers:{authorization:'Bearer '+token,'x-display-album':album,...headers}}),id)
  const named=id=>req(id,{'X-Display-People':'named'})
  assert.deepEqual((await (await req()).json()).items,[])
  const add = await change('POST',{hash:'testphoto',caption:'A picnic'})
  assert.equal(add.status,200)
  const approved = (await add.json()).id
  assert.equal((await pg.query('select named_batch_closed from display_albums where id=$1',[album])).rows[0].named_batch_closed,true)
  assert.equal((await (await change('POST',{hash:'testphoto',caption:'A picnic'})).json()).id,approved)
  assert.equal((await change('POST',{hash:'testvideo'})).status,404)
  const otherItem=(await (await change('POST',{hash:'testother'},other)).json()).id
  const manifest=await (await req()).json()
  assert.equal(manifest.items.length,1)
  assert.equal(manifest.items[0].id,approved)
  assert.equal((await req(otherItem)).status,404)
  assert.equal(await (await req(approved)).text(),'jpeg bytes')

  // A name elsewhere, a caption, and empty or placeholder tags do not qualify.
  await pg.exec("insert into photo_people values ('testother','Test Elsewhere'),('testphoto',null),('testphoto',' '),('testphoto','???'),('testphoto','Unknown'),('testphoto','#unidentifiable')")
  const empty = await named()
  assert.equal(empty.headers.get('x-display-people'),'named')
  assert.deepEqual((await empty.json()).items,[])
  assert.equal((await named(approved)).status,404)
  assert.equal((await named(otherItem)).status,404)
  assert.equal(fetches,1)
  await pg.exec("insert into photo_people values ('testphoto','Test One')")
  const solo=await (await named()).json()
  assert.deepEqual(solo.items,manifest.items)
  assert.notEqual(solo.revision,manifest.revision)
  await pg.exec("insert into photo_people values ('testphoto','Test Two')")
  const group=await (await named()).json()
  assert.deepEqual(group,solo)
  assert.ok(!JSON.stringify(group).includes('Test One'))
  const pixels=await named(approved)
  assert.equal(pixels.headers.get('x-display-people'),'named')
  assert.equal(await pixels.text(),'jpeg bytes')

  // The post-fetch permission check must see the current set of names.
  onFetch=()=>pg.exec("delete from photo_people where hash='testphoto'")
  const removed=await named(approved)
  onFetch=null
  assert.equal(removed.status,404)
  assert.equal(removed.headers.has('x-display-people'),false)
  assert.equal(await removed.text(),'')
  assert.deepEqual((await (await named()).json()).items,[])
  assert.deepEqual(await (await req()).json(),manifest)
  await pg.exec("insert into photo_people values ('testphoto','Test One')")
  for(const col of ['hidden=true', "md5='new'",'drive_id=null']){
    await pg.exec("update photos set "+col+" where hash='testphoto'")
    assert.equal((await req(approved)).status,404)
    assert.equal((await (await req()).json()).items.length,0)
    assert.equal((await named(approved)).status,404)
    assert.deepEqual((await (await named()).json()).items,[])
    assert.equal((await (await change('GET')).json()).items[0].hash,null)
    await pg.exec("update photos set hidden=false, md5='a1', drive_id='d1' where hash='testphoto'")
  }
  assert.equal((await change('DELETE',{id:approved})).status,200)
  assert.equal((await req(approved)).status,404)
  assert.equal((await named(approved)).status,404)
  assert.equal(fetches,3)
  // A one-off owner snapshot is available only on the designated, empty
  // grant. A prior removal must never be swept back onto the display.
  process.env.DISPLAY_ALBUM_ID=album
  assert.equal((await change('POST',{action:'countNamed'})).status,409)
  const batchToken='y'.repeat(43)
  const grant=(await pg.query("insert into display_albums (token_sha256,expires_at) values ($1, now()+interval '1 day') returning id",
    [createHash('sha256').update(batchToken).digest('hex')])).rows[0].id
  const choose=(action,fields={})=>change('POST',{action,...fields},grant)
  assert.equal((await choose('countNamed')).status,404)
  process.env.DISPLAY_ALBUM_ID=grant
  await pg.exec(`insert into photos(hash,drive_id,md5,media)
    select 'bulk-test-'||n, 'd-sample-'||n, 'sum-'||n, 'photo' from generate_series(1,641) n;
    insert into photo_people select hash,'Sample A' from photos where hash like 'bulk-test-%';
    insert into photo_people values ('bulk-test-1','Sample B'),('testvideo','Sample C');
    update photos set hidden=true where hash='bulk-test-2';
    update photos set drive_id=null where hash='bulk-test-3';
    update photo_people set name='Unknown' where hash='bulk-test-4';`)
  const preview=await (await choose('countNamed')).json()
  assert.equal(preview.count,640)
  assert.deepEqual(Object.keys(preview).sort(),['count','revision'])
  assert.equal((await choose('approveNamed',{count:preview.count})).status,409)
  await pg.exec("update photos set md5='changed' where hash='bulk-test-1'")
  assert.equal((await choose('approveNamed',preview)).status,409)
  const fresh=await (await choose('countNamed')).json()
  assert.equal((await choose('approveNamed',fresh)).status,200)
  assert.equal((await choose('approveNamed',fresh)).status,409)
  assert.equal((await change('POST',{hash:'testphoto'},grant)).status,409)
  const review=await (await change('GET',undefined,grant)).json()
  assert.equal(review.batch,true)
  assert.equal(review.total,640)
  assert.equal(review.items.length,1)
  const pick=(id,query='')=>slideshow(new Request('https://example.test/api/slideshow'+query,
    {headers:{authorization:'Bearer '+batchToken,'x-display-album':grant}}),id)
  async function windowItems(){
    const ids=[],first=await pick()
    assert.equal(first.status,200)
    assert.equal(first.headers.get('x-display-people'),'named')
    let page=await first.json()
    const revision=page.revision
    for(;;){
      assert.equal(page.items.length,20)
      assert.equal(page.revision,revision)
      assert.ok(!JSON.stringify(page).includes('bulk-test-'))
      ids.push(...page.items.map(i=>i.id))
      if(!page.nextCursor)break
      page=await (await pick(undefined,'?cursor='+page.nextCursor)).json()
    }
    assert.equal(new Set(ids).size,60)
    return ids
  }
  const page=await (await pick()).json()
  const stale=()=>pick(undefined,'?cursor='+page.nextCursor)
  const first=await windowItems()
  const outside=(await pg.query('select id,photo_hash from display_items where album_id=$1 order by id offset 100 limit 1',[grant])).rows[0]
  await pg.query('update photos set hidden=true where hash=$1',[outside.photo_hash])
  assert.equal((await stale()).status,409)
  assert.equal((await pick(outside.id)).status,404)
  await pg.query('update photos set hidden=false where hash=$1',[outside.photo_hash])
  await pg.query("update display_albums set named_batch_at=now()-interval '21 minutes' where id=$1",[grant])
  assert.equal((await stale()).status,409)
  const second=await windowItems()
  assert.equal(new Set([...first,...second]).size,120)
  await pg.exec("insert into photo_people values ('bulk-test-4','Later')")
  assert.equal((await (await change('GET',undefined,grant)).json()).total,640)
  onFetch=()=>pg.query("delete from photo_people where hash=$1",[outside.photo_hash])
  assert.equal((await pick(outside.id)).status,404)
  onFetch=null
  assert.equal((await pick(outside.id)).status,404)
  assert.equal((await change('DELETE',{id:first[0]},grant)).status,200)
  assert.equal((await pick(first[0])).status,404)
  assert.equal((await (await change('GET',undefined,grant)).json()).total,639)
  assert.equal((await choose('withdrawNamed')).status,409)
  assert.equal((await choose('withdrawNamed',{confirm:true})).status,200)
  assert.equal((await pick(first[1])).status,404)
  assert.deepEqual((await (await pick()).json()).items,[])
  assert.equal((await choose('countNamed')).status,409)
  assert.equal((await change('POST',{hash:'testphoto'},grant)).status,200)
  assert.equal((await (await change('GET',undefined,other)).json()).items[0].id,otherItem)
  console.log('PASS named snapshot, 640 approvals, rollback, slot rotation, stale cursors and withdrawals.')
  await pg.exec("update display_albums set revoked_at=now()")
  assert.equal((await req()).status,401)
  assert.equal((await named()).status,401)
  for(const role of ['anon','authenticated']) {
    await pg.exec("set role "+role)
    for(const table of ['display_albums','display_items','display_eligible','display_named_candidates']) await assert.rejects(pg.query('select * from '+table), /permission denied/)
    await pg.exec("reset role")
  }
  await pg.close()
  console.log("PASS in-memory PostgreSQL. 0023 applied twice; owner, idempotent add, video refusal, cross-album, named-only manifest and bytes, group, last name removed mid-read, legacy reads, hide, replace, unbind, hidden owner item, remove, revoke and role isolation.")
}
run().catch(e=>{console.error(e.message);process.exit(1)})
