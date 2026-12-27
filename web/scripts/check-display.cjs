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
  let videoFetches=0, duringVideo=null
  require.cache[require.resolve('../lib/drive.ts')] = {exports:{mediaRange: async()=>{
    videoFetches++
    await duringVideo?.()
    return new Response('clip',{status:206,headers:{'content-range':'bytes 0-3/4'}})
  }},loaded:true}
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
  // The people rules run once, after the fetch: a refused photo may be opened
  // inside the server but is never sent. The other album's photo is not opened.
  assert.equal(fetches,2)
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
  // Hidden, replaced, unbound and removed photos are still never opened.
  assert.equal(fetches,4)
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
  assert.equal(review.canVideos,false) // the server can go first
  assert.equal((await choose('countVideos')).status,409)
  await pg.exec(load('migrations/0009_video_checks.sql'))
  await pg.exec(load('migrations/0025_display_named_videos.sql'))
  await pg.exec(load('migrations/0025_display_named_videos.sql'))
  await pg.exec('create table faces (hash text, group_id text); create table group_names (group_id text, name text, contested boolean not null default false)')
  await pg.exec(load('migrations/0027_display_people_rules.sql'))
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
  // Video approval must be separate, current, pinned and explicitly negotiated.
  const videoReview=async()=>await (await change('GET',undefined,grant)).json()
  assert.equal((await videoReview()).canVideos,true)
  const mixed=(id,query='')=>slideshow(new Request('https://example.test/api/slideshow'+query,
    {headers:{authorization:'Bearer '+batchToken,'x-display-album':grant,'x-display-video':'muted','x-display-people':'named'}}),id,!!id)
  const previewVideos=async()=>await (await choose('countVideos')).json()
  assert.equal((await previewVideos()).count,0)
  await pg.exec(`insert into photos(hash,drive_id,md5,media)
    select 'clip-'||n, 'file-'||n, 'sum-'||n, 'video' from generate_series(1,8) n;
    insert into photo_people select hash,'Sample One' from photos where hash like 'clip-%';
    insert into photo_people values ('clip-1','Sample Two');
    insert into video_checks(hash,status,mime) select hash,'ok','video/webm' from photos where hash like 'clip-%';
    update video_checks set status='held' where hash='clip-2';
    update photos set md5=null where hash='clip-3';
    update video_checks set mime='video/other' where hash='clip-4';
    update photos set hidden=true where hash='clip-5';
    update photos set drive_id=null where hash='clip-6';
    update photo_people set name='Unknown' where hash='clip-7';
    update video_checks set status='unplayable' where hash='clip-8';`)
  const videos=await previewVideos()
  assert.deepEqual(Object.keys(videos).sort(),['count','revision'])
  assert.equal(videos.count,1)
  assert.equal((await choose('approveVideos',{count:1})).status,409)
  await pg.exec("update photos set md5='replaced' where hash='clip-1'")
  assert.equal((await choose('approveVideos',videos)).status,409)
  assert.equal((await choose('approveVideos',await previewVideos())).status,200)
  assert.equal((await choose('approveVideos',videos)).status,409)
  const ownerVideos=await videoReview()
  assert.equal(ownerVideos.videoCount,1)
  assert.equal(ownerVideos.videoBatch,true)
  assert.equal(ownerVideos.canVideos,false)
  await pg.exec("update photos set hidden=false where hash='clip-5'") // no automatic additions
  await windowItems() // legacy photo-only pages remain intact
  // Private people rules on made-up names. A blocked person wins over any
  // other, tagged or only seen, and one person never appears without company.
  const rows=async q=>(await pg.query(q)).rows
  const [good,blockedTag,noFace,alone,contested,blockedFace]=(await pg.query(`select i.photo_hash as hash from display_items i
    join photo_people pp on pp.hash=i.photo_hash where i.album_id=$1 and pp.name='Sample A' order by i.id limit 6`,[grant])).rows.map(r=>r.hash)
  const allowed=()=>rows('select album_id,hash from display_allowed_people order by album_id,hash')
  // 0028 answers the list from one view. It must equal the two views that
  // guard every picture and clip, with the display's own first names.
  const guarded=()=>rows(`select d.id,d.album_id,d.kind,d.caption,d.date_label,d.turn,d.width,d.height,d.version,
      (select array_agg(distinct split_part(btrim(pp.name),' ',1) order by split_part(btrim(pp.name),' ',1)) from photo_people pp
        where pp.hash=d.hash and name_key(pp.name) not in ('','unknown','unidentified','unidentifiable')) as names
    from (select e.id,e.album_id,'photo' as kind,e.photo_hash as hash,e.caption,e.date_label,e.turn,e.width,e.height,
        md5(json_build_array(e.drive_id,e.md5)::text) as version
      from display_eligible e join display_albums a on a.id=e.album_id where a.named_batch_at is not null
      union all select e.id,e.album_id,'video',i.video_hash,null,null,0,e.width,e.height,md5(json_build_array(e.drive_id,e.md5,e.mime)::text)
      from display_video_eligible e join display_video_items i on i.id=e.id) d order by d.id`)
  const matches=async()=>assert.deepEqual(await rows('select * from display_focus_rows order by id'),await guarded())
  const ruled=async()=>{
    await pg.query("insert into display_people_rules values ($1,array['blocked person'],'the host')",[grant])
    await pg.exec("insert into group_names values ('g1','Sample A',false),('g2','Sample A',true),('g3','Blocked Person',false),('g4','The Host',false),('g5','Sample One',false)")
    for(const [hash,group] of [[good,'g1'],[blockedTag,'g1'],[alone,'g4'],[contested,'g2'],[blockedFace,'g1'],[blockedFace,'g3'],['clip-1','g5']])
      await pg.query('insert into faces values ($1,$2)',[hash,group])
    await pg.query("insert into photo_people values ($1,'Blocked Person'),($1,null),($2,null)",[blockedTag,good])
    await pg.query("update photo_people set name='The Host' where hash=$1",[alone])
  }
  await pg.exec('begin')
  const openBefore=await allowed()
  await ruled()
  const before=await allowed()
  assert.deepEqual(before.filter(r=>r.album_id===grant).map(r=>r.hash).sort(),[good,'clip-1'].sort())
  await pg.exec('rollback')
  await pg.exec(load('migrations/0028_display_list_once.sql'))
  await pg.exec(load('migrations/0028_display_list_once.sql'))
  assert.deepEqual(await allowed(),openBefore)
  await matches()
  assert.ok((await guarded()).length>600)
  await pg.exec('begin')
  await ruled()
  assert.deepEqual(await allowed(),before)
  await matches()
  assert.equal((await guarded()).length,2)
  const idOf=async hash=>(await pg.query('select id from display_items where album_id=$1 and photo_hash=$2',[grant,hash])).rows[0].id
  assert.equal((await pick(await idOf(good))).status,200)
  for(const hash of [blockedTag,noFace,alone,contested,blockedFace]) assert.equal((await pick(await idOf(hash))).status,404)
  await pg.exec('rollback')
  console.log('PASS people rules 0027, the same answers from 0028, one list equal to the guarded views.')
  process.env.DISPLAY_PRIORITY_NAMES='Sample,Unknown'
  const focused = (choice='list',cursor='') => slideshow(new Request('https://example.test/api/slideshow'+cursor,
    {headers:{authorization:'Bearer '+batchToken,'x-display-album':grant,'x-display-video':'muted',
      'x-display-people':'named','x-display-focus':choice}}))
  const optIn=await focused()
  assert.equal(optIn.status,200)
  assert.equal(optIn.headers.get('x-display-focus'),'list')
  const optBody=await optIn.json()
  assert.deepEqual(optBody.people.map(p=>p.name),['Sample'])
  assert.equal(optBody.focus,'')
  assert.equal(optBody.items.length,61)
  assert.equal(optBody.nextCursor,null)
  const smaller=await (await focused('list','?limit=20')).json()
  assert.equal(smaller.items.length,20)
  assert.ok(smaller.nextCursor)
  assert.equal((await focused('list','?limit=67')).status,400)
  const tokenId=optBody.people[0].id
  assert.match(tokenId,/^[0-9a-f]{32}$/)
  assert.equal((await (await focused(tokenId)).json()).focus,tokenId)
  assert.equal((await focused('invalid')).status,400)
  assert.equal((await focused(tokenId,'?cursor='+smaller.nextCursor)).status,409)
  assert.equal((await (await focused('0'.repeat(32))).json()).focus,'')
  assert.ok(!JSON.stringify(optBody).includes('Sample One'))
  assert.ok(!JSON.stringify(optBody).includes('bulk-test-'))
  assert.ok(!JSON.stringify(optBody).includes('drive_id'))
  assert.equal((await (await mixed()).json()).people,undefined)
  console.log('PASS private choices, album scope, first names, cursor binding, legacy clients.')
  const head=await mixed()
  assert.equal(head.headers.get('x-display-video'),'muted')
  const nextVideo=(await head.json()).nextCursor
  const videoPage=await (await mixed(undefined,'?cursor='+nextVideo)).json()
  const clip=videoPage.items.find(item=>item.kind==='video')
  assert.deepEqual(clip,{id:clip.id,caption:null,date:null,kind:'video',aspectRatio:null})
  assert.equal((await pick(clip.id)).status,404)
  assert.equal((await mixed(first[1])).status,404)
  const stream=await mixed(clip.id)
  assert.equal(stream.status,206)
  assert.equal(stream.headers.get('content-type'),'video/webm')
  assert.equal(await stream.text(),'clip')
  for(const update of ["md5='other'", "drive_id='another'", 'hidden=true']){
    await pg.exec("update photos set "+update+" where hash='clip-1'")
    assert.equal((await mixed(clip.id)).status,404)
    await pg.exec("update photos set hidden=false,md5='replaced',drive_id='file-1' where hash='clip-1'")
  }
  await pg.exec("update video_checks set status='held' where hash='clip-1'")
  assert.equal((await mixed(clip.id)).status,404)
  assert.equal((await mixed(undefined,'?cursor='+nextVideo)).status,409)
  assert.equal(videoFetches,1)
  await pg.exec("update video_checks set status='ok' where hash='clip-1'")
  duringVideo=()=>pg.exec("delete from photo_people where hash='clip-1'")
  const lost=await mixed(clip.id)
  assert.equal(lost.status,404)
  assert.equal(await lost.text(),'')
  duringVideo=null
  await pg.exec("insert into photo_people values ('clip-1','Example')")
  assert.equal((await choose('withdrawVideos')).status,409)
  assert.equal((await choose('withdrawVideos',{confirm:true})).status,200)
  assert.equal((await mixed(clip.id)).status,404)
  assert.equal((await choose('countVideos')).status,409)
  assert.equal((await videoReview()).videoCount,0)
  assert.equal((await pick(first[1])).status,200)
  console.log('PASS isolated video approval, review, stale selection, scoped manifest, current visibility and moderation, withdrawal.')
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
    for(const table of ['display_albums','display_items','display_eligible','display_named_candidates',
      'display_video_items','display_named_video_candidates','display_video_eligible',
      'display_people_rules','display_allowed_people','display_focus_rows']) await assert.rejects(pg.query('select * from '+table), /permission denied/)
    await pg.exec("reset role")
  }
  await pg.close()
  console.log("PASS in-memory PostgreSQL. 0023 applied twice; owner, idempotent add, video refusal, cross-album, named-only manifest and bytes, group, last name removed mid-read, legacy reads, hide, replace, unbind, hidden owner item, remove, revoke and role isolation.")
}
run().catch(e=>{console.error(e.message);process.exit(1)})
