// From web/ run node --import tsx scripts/check-display-codes.cjs with
// DISPLAY_TEST_PGLITE set to the same local module as check-display.cjs.
// Synthetic accounts and mail transport only. No network, secrets or writes.
const { PGlite } = require(process.env.DISPLAY_TEST_PGLITE || '@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
async function run() {
  const pg = new PGlite()
  const load = file => readFileSync('supabase/' + file, 'utf8')
  await pg.exec(load('test/shim.sql'))
  await pg.exec(load('migrations/0016_email_access.sql'))
  await pg.exec(load('migrations/0026_display_codes.sql'))
  await pg.exec(load('migrations/0026_display_codes.sql'))
  await pg.exec('create table gate_attempts(ip_hash text, ok boolean)')
  for (const role of ['anon', 'authenticated']) {
    await pg.exec('set role ' + role)
    for (const table of ['display_codes', 'display_codes_id_seq'])
      await assert.rejects(pg.query('select * from ' + table), /permission denied/)
    await pg.exec('reset role')
  }
  const tag = conn => async (strings, ...args) => {
    const query = strings.reduce((q, part, i) => q + (i ? '$' + i : '') + part, '')
    return (await conn.query(query, args)).rows
  }
  const db = tag(pg)
  db.begin = work => pg.transaction(tx => work(tag(tx)))
  require.cache[require.resolve('../lib/db.ts')] = { exports: { sql: () => db }, loaded: true }
  let last, deliver = true
  const mail = require('../lib/mail.ts')
  require.cache[require.resolve('../lib/mail.ts')] = { exports: { codeMail: mail.codeMail,
    send: async message => { last = message; return deliver } }, loaded: true }
  const email = 'editor@example.test', viewer = 'viewer@example.test', ip = 'synthetic', site = 'https://example.test'
  process.env.SESSION_SECRET = 'synthetic-code-test-only'
  process.env.DISPLAY_OWNER_EMAILS = [email, viewer].join(',')
  const { verifyLink } = require('../lib/session.ts')
  const { sendDisplayCode, checkDisplayCode, checkCode, sendCode } = require('../lib/access.ts')
  const issue = () => sendDisplayCode(email, ip, site)
  const checked = code => checkDisplayCode(email, code, ip)
  const open = async () => {
    const link = new URL(last.text.match(/https:\/\/[^\s]+/)[0])
    const result = await verifyLink(link.searchParams.get('t'))
    assert.ok(result.limited && link.searchParams.get('display') === '1')
    return result.code
  }
  const count = async table => (await pg.query('select count(*)::int as n from ' + table)).rows[0].n
  assert.equal(await sendDisplayCode('elsewhere@example.test', ip, site), 'mail')
  assert.equal(await issue(), 'sent')
  const first = await open()
  assert.equal(await issue(), 'wait')
  assert.equal((await checkCode(email, first, ip)).ok, false)
  assert.deepEqual(await checked(first), { ok: true, name: 'Display' })
  assert.equal((await checked(first)).ok, false)
  assert.equal(await count('access_people'), 0)
  assert.equal(await count('access_codes'), 0)
  assert.equal(await count('access_sends'), 1)
  assert.equal(await issue(), 'sent')
  const second = await open()
  for (let n = 1; n <= 5; n++) {
    const wrong = await checked(second === '000000' ? '000001' : '000000')
    assert.equal(wrong.why, n === 5 ? 'spent' : 'wrong')
  }
  assert.equal((await checked(second)).ok, false)
  assert.equal(await issue(), 'sent')
  const third = await open()
  await pg.exec("update display_codes set expires_at = now() - interval '1 minute'")
  assert.equal((await checked(third)).why, 'old')
  assert.equal(await issue(), 'sent')
  const fourth = await open()
  await pg.query("insert into access_people(email,name,status) values ($1,'Sam','no'), ($2,'Pat','yes')", [email,viewer])
  assert.equal((await checked(fourth)).ok, false)
  assert.equal(await issue(), 'mail')
  assert.equal(await sendDisplayCode(viewer, ip, site), 'mail')
  assert.equal(await sendCode({ email: viewer, name: 'Pat', status: 'yes' }, ip, site), 'sent')
  const viewerCode = last.subject.match(/\d{6}/)[0]
  assert.equal((await checkDisplayCode(viewer, viewerCode, ip)).ok, false)
  assert.equal((await checkCode(viewer, viewerCode, ip)).ok, true)
  await pg.query('delete from access_people where email=$1',[email])
  assert.equal((await checked(fourth)).ok, true)
  deliver = false
  assert.equal(await issue(), 'mail')
  assert.equal((await checked(await open())).ok, false)
  assert.equal(await issue(), 'mail')
  assert.equal(await issue(), 'many')
  await pg.close()
  console.log('PASS display-only mail, cap, expiry, one-use, attempts, viewer separation and role isolation.')
}
run().catch(error => { console.error('Display code check failed', error.stack.split('\n').find(s => s.includes('at run'))); process.exit(1) })
