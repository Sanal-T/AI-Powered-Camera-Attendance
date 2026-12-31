const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);

async function backupPostgres() {
  const directory = path.join(__dirname, 'backups');
  const file = path.join(directory, 'attendance-' + new Date().toISOString().slice(0,10) + '.dump');
  if (fs.existsSync(file)) return;
  const target = new URL(process.env.ATTENDANCE_DATABASE_URL);
  const bin = path.join(process.env.ProgramFiles, 'PostgreSQL', '16', 'bin');
  const tmp = file + '.' + process.pid + '.tmp';
  const options = {windowsHide:true, env:{...process.env, PGPASSWORD:decodeURIComponent(target.password)}};
  await run(path.join(bin, 'pg_dump.exe'), ['-w','-Fc','-h',target.hostname,'-p',target.port || '5432',
    '-U',decodeURIComponent(target.username),'-d',target.pathname.slice(1),'-f',tmp], options);
  await run(path.join(bin,'pg_restore.exe'), ['--list',tmp], options);
  fs.renameSync(tmp,file);
  const dumps = fs.readdirSync(directory).filter(name => /^attendance-\d{4}-\d\d-\d\d\.dump$/.test(name)).sort();
  for (const old of dumps.slice(0,-30)) fs.unlinkSync(path.join(directory,old));
}

module.exports = backupPostgres;
