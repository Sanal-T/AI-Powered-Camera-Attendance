const { Worker, MessageChannel, receiveMessageOnPort, workerData, isMainThread } = require('node:worker_threads');
const assert = require('node:assert/strict');

// Preserve the synchronous database API. The worker owns one PostgreSQL session.
class PostgresStore {
  constructor() {
    const {port1, port2} = new MessageChannel();
    this.port = port1;
    this.signal = new Int32Array(new SharedArrayBuffer(4));
    this.worker = new Worker(__filename, {workerData:{port:port2, signal:this.signal}, transferList:[port2]});
    this.worker.unref();
    this.port.unref();
  }
  request(action, data, deliveryId) {
    if (this.failed) throw Error('PostgreSQL session unavailable');
    Atomics.store(this.signal, 0, 0);
    this.port.postMessage({action, data, deliveryId});
    if (Atomics.wait(this.signal, 0, 0, 90000) === 'timed-out') {
      this.failed = true;
      this.worker.terminate();
      throw Error('PostgreSQL transaction timeout');
    }
    const result = receiveMessageOnPort(this.port).message;
    if (result.error) throw Error(result.error);
    return result.value;
  }
}
module.exports = PostgresStore;

if (!isMainThread && workerData?.port) {
  const {port,signal} = workerData;
  const client = new (require('pg').Client)({connectionString:process.env.ATTENDANCE_DATABASE_URL, connectionTimeoutMillis:5000});
  const query = (sql, args) => client.query(sql,args);
  const names = {attendance:'attendance_daily', selfies:'archived_selfies', cameraEvents:'camera_events',
    unknownDetections:'unknown_detections', employees:'employees', sites:'sites', holidays:'holidays',
    pending_messages:'pending_messages', payroll:'payroll', quarantinedAttendance:'quarantined_attendance'};
  let previous = {};
  async function load() {
    const {rows} = await query('SELECT body FROM settings WHERE pos=0');
    if (!rows.length) return null;
    const db = rows[0].body;
    for (const [key,table] of Object.entries(names)) {
      db[key] = (await query('SELECT body FROM '+table+' ORDER BY pos')).rows.map(r=>r.body);
    }
    return db;
  }
  function snapshot(data) {
    const settings = {...data};
    const result = {};
    for (const [key,table] of Object.entries(names)) {
      result[table] = (data[key] || []).map(row=>JSON.stringify(row));
      delete settings[key];
    }
    result.settings = [JSON.stringify(settings)];
    return result;
  }
  async function execute(action,data,deliveryId) {
    if (action==='open') {
      await client.connect();
      if (!(await query('SELECT pg_try_advisory_lock(731243) AS ok')).rows[0].ok) throw Error('Attendance writer already running');
      await query('BEGIN');
      for (const table of [...Object.values(names),'settings']) {
        await query('CREATE TABLE IF NOT EXISTS '+table+' (pos integer PRIMARY KEY, body jsonb NOT NULL)');
      }
      await query(`CREATE OR REPLACE VIEW punches AS SELECT a.pos, a.body->>'employeeId' employee_id,
        a.body->>'date' work_date, p->>'deliveryId' delivery_id, p->>'cameraId' camera_id,
        p->>'cameraName' camera_name, p->>'confidence' confidence, p->>'source' source, p AS body
        FROM attendance_daily a CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(a.body->'punches')='array' THEN a.body->'punches' ELSE '[]' END) p;
        CREATE TABLE IF NOT EXISTS cctv_deliveries(delivery_id text PRIMARY KEY, received_at timestamptz DEFAULT now());
        -- Retention shifts rows to earlier positions. Check delivery uniqueness
        -- after the whole batch has moved, including existing installations.
        DO $migration$
        BEGIN
          IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='camera_events'::regclass AND conname='camera_delivery' AND condeferrable AND condeferred) THEN
            ALTER TABLE camera_events ADD COLUMN unique_delivery text GENERATED ALWAYS AS
              (CASE WHEN body->>'id' ~ '^cctv_log_[a-f0-9]{32}$' THEN body->>'id' END) STORED;
            ALTER TABLE camera_events ADD CONSTRAINT camera_delivery_new UNIQUE (unique_delivery) DEFERRABLE INITIALLY DEFERRED;
            IF EXISTS (SELECT FROM pg_index WHERE indrelid='camera_events'::regclass AND indexrelid=to_regclass('camera_delivery')) THEN
              DROP INDEX camera_delivery;
            END IF;
            ALTER TABLE camera_events RENAME CONSTRAINT camera_delivery_new TO camera_delivery;
          END IF;
        END $migration$;
        CREATE TABLE IF NOT EXISTS attendance_audit(changed_at timestamptz DEFAULT now(), old_row jsonb, new_row jsonb);
        CREATE OR REPLACE FUNCTION audit_changes() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO attendance_audit(old_row,new_row) VALUES(OLD.body,NEW.body); RETURN NULL; END $$;
        CREATE OR REPLACE TRIGGER attendance_changes AFTER UPDATE OR DELETE ON attendance_daily
          FOR EACH ROW EXECUTE FUNCTION audit_changes()`);
      await query('COMMIT');
      const current = await load();
      if (current) previous = snapshot(current);
      return current;
    }
    if (action==='received') return (await query('SELECT 1 FROM cctv_deliveries WHERE delivery_id=$1',[data])).rowCount > 0;
    if (action==='reload') return load();
    const next = snapshot(data);
    if (previous.settings) assert.deepEqual(next.archived_selfies,previous.archived_selfies,'Selfie archive is read-only');
    await query('BEGIN');
    if (deliveryId) await query('INSERT INTO cctv_deliveries(delivery_id) VALUES($1)',[deliveryId]);
    for (const [table,rows] of Object.entries(next)) {
      const old = previous[table] || [];
      const changed = [];
      rows.forEach((body,pos)=>{ if (old[pos]!==body) changed.push('{"pos":'+pos+',"body":'+body+'}'); });
      if (rows.length<old.length) await query('DELETE FROM '+table+' WHERE pos >= $1',[rows.length]);
      if (changed.length) await query('INSERT INTO '+table+' SELECT pos,body FROM jsonb_to_recordset($1) AS t(pos int,body jsonb) ON CONFLICT(pos) DO UPDATE SET body=excluded.body',['['+changed.join(',')+']']);
    }
    if (action==='migrate') {
      await query(`INSERT INTO cctv_deliveries(delivery_id)
        SELECT delivery_id FROM punches WHERE delivery_id ~ '^[a-f0-9]{32}$'
        ON CONFLICT DO NOTHING`);
      const loaded = await load();
      assert.ok(require('util').isDeepStrictEqual(loaded,data),'PostgreSQL migration parity failed');
    }
    await query('COMMIT');
    previous = next;
    return true;
  }
  port.on('message',async ({action,data,deliveryId})=>{
    try { port.postMessage({value:await execute(action,data,deliveryId)}); }
    catch (err) {
      await query('ROLLBACK').catch(()=>{});
      port.postMessage({error:err.message});
    } finally {
      Atomics.store(signal,0,1);
      Atomics.notify(signal,0);
    }
  });
}
