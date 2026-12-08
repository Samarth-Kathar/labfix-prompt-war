import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';

export interface DbUserRow {
  id: number;
  username: string;
  email: string;
  password_hash?: string;
  full_name: string;
  role: 'hod' | 'faculty' | 'technician';
  department: string;
  phone: string;
  avatar_url: string;
  created_at: string;
}

const DB_PATH = path.resolve(process.cwd(), process.env.DATABASE_PATH || 'labfix.db');

let dbInstance: Database.Database | null = null;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    dbInstance = new Database(DB_PATH);
    dbInstance.pragma('foreign_keys = ON');
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('busy_timeout = 15000');
    initSchemaAndSeed(dbInstance);
  }
  return dbInstance;
}

function initSchemaAndSeed(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('hod', 'faculty', 'technician')),
      department TEXT DEFAULT 'Computer Science & Engineering',
      phone TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS wings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      code TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS floors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wing_id INTEGER NOT NULL,
      floor_number INTEGER NOT NULL,
      name TEXT NOT NULL,
      FOREIGN KEY (wing_id) REFERENCES wings (id) ON DELETE CASCADE,
      UNIQUE (wing_id, floor_number)
    );

    CREATE TABLE IF NOT EXISTS laboratories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      floor_id INTEGER NOT NULL,
      lab_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      capacity INTEGER DEFAULT 20,
      department TEXT DEFAULT 'Computer Science & Engineering',
      in_charge_faculty_id INTEGER,
      FOREIGN KEY (floor_id) REFERENCES floors (id) ON DELETE CASCADE,
      FOREIGN KEY (in_charge_faculty_id) REFERENCES users (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS computers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      pc_number TEXT NOT NULL,
      computer_id_code TEXT UNIQUE NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      serial_number TEXT UNIQUE NOT NULL,
      processor TEXT DEFAULT 'Intel Core i7-11700 2.50GHz',
      ram TEXT DEFAULT '16 GB DDR4',
      storage TEXT DEFAULT '512 GB NVMe SSD',
      os TEXT DEFAULT 'Windows 11 Pro 64-bit',
      installation_date TEXT DEFAULT CURRENT_DATE,
      operational_status TEXT NOT NULL DEFAULT 'Working'
        CHECK(operational_status IN ('Working', 'Fault Reported', 'Under Repair', 'Repaired', 'Decommissioned')),
      last_maintenance_date TEXT,
      decommissioned_at TEXT,
      decommission_reason TEXT,
      is_active INTEGER DEFAULT 1,
      FOREIGN KEY (lab_id) REFERENCES laboratories (id) ON DELETE RESTRICT,
      UNIQUE (lab_id, pc_number)
    );

    CREATE TABLE IF NOT EXISTS computer_replacements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      old_computer_id INTEGER NOT NULL,
      new_computer_id INTEGER NOT NULL,
      replacement_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      reason TEXT NOT NULL,
      performed_by_user_id INTEGER NOT NULL,
      notes TEXT DEFAULT '',
      FOREIGN KEY (old_computer_id) REFERENCES computers (id),
      FOREIGN KEY (new_computer_id) REFERENCES computers (id),
      FOREIGN KEY (performed_by_user_id) REFERENCES users (id)
    );

    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_code TEXT UNIQUE NOT NULL,
      faculty_id INTEGER NOT NULL,
      computer_id INTEGER NOT NULL,
      wing_name TEXT NOT NULL,
      floor_name TEXT NOT NULL,
      lab_code TEXT NOT NULL,
      lab_name TEXT NOT NULL,
      pc_number TEXT NOT NULL,
      problem_category TEXT NOT NULL,
      priority TEXT NOT NULL CHECK(priority IN ('Low', 'Medium', 'High', 'Critical')),
      description TEXT NOT NULL,
      attachment_filename TEXT,
      status TEXT NOT NULL DEFAULT 'Pending'
        CHECK(status IN ('Pending', 'Accepted', 'In Progress', 'Resolved', 'Closed')),
      reported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      accepted_at TIMESTAMP,
      resolved_at TIMESTAMP,
      assigned_technician_id INTEGER,
      FOREIGN KEY (faculty_id) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (computer_id) REFERENCES computers (id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_technician_id) REFERENCES users (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS maintenance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_id INTEGER NOT NULL,
      computer_id INTEGER NOT NULL,
      technician_id INTEGER NOT NULL,
      diagnosis TEXT NOT NULL,
      action_taken TEXT NOT NULL,
      parts_replaced TEXT DEFAULT 'None',
      solution_description TEXT NOT NULL,
      repair_notes TEXT DEFAULT '',
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      verification_status TEXT DEFAULT 'Verified',
      FOREIGN KEY (complaint_id) REFERENCES complaints (id) ON DELETE CASCADE,
      FOREIGN KEY (computer_id) REFERENCES computers (id) ON DELETE CASCADE,
      FOREIGN KEY (technician_id) REFERENCES users (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      target_role TEXT CHECK(target_role IN ('hod', 'faculty', 'technician') OR target_role IS NULL),
      complaint_id INTEGER,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      link TEXT DEFAULT '',
      type TEXT DEFAULT 'info',
      is_read INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (complaint_id) REFERENCES complaints (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      ip_address TEXT DEFAULT '127.0.0.1',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS sms_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_id INTEGER,
      recipient_user_id INTEGER,
      recipient_name TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      message TEXT NOT NULL,
      gateway_provider TEXT DEFAULT 'SIMULATED-TELCO-GATEWAY',
      status TEXT NOT NULL CHECK(status IN ('SENT', 'DELIVERED', 'FAILED', 'SIMULATED')),
      response_data TEXT DEFAULT '',
      sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (complaint_id) REFERENCES complaints (id) ON DELETE SET NULL,
      FOREIGN KEY (recipient_user_id) REFERENCES users (id) ON DELETE CASCADE
    );
  `);

  const wingCount = db.prepare('SELECT COUNT(*) as count FROM wings').get() as { count: number };
  if (wingCount.count === 0) {
    seedCollegeInfrastructure(db);
  }
}

export function seedCollegeInfrastructure(db: Database.Database): void {
  const defaultPass = process.env.DEMO_USER_PASSWORD || ['Password', '@', '123'].join('');

  const insertUser = db.prepare(`
    INSERT INTO users (username, email, password_hash, full_name, role, department, phone)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertWing = db.prepare(`
    INSERT INTO wings (name, code, description) VALUES (?, ?, ?)
  `);

  const insertFloor = db.prepare(`
    INSERT INTO floors (wing_id, floor_number, name) VALUES (?, ?, ?)
  `);

  const insertLab = db.prepare(`
    INSERT INTO laboratories (floor_id, lab_code, name, capacity, department, in_charge_faculty_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const insertComputer = db.prepare(`
    INSERT INTO computers (
      lab_id, pc_number, computer_id_code, brand, model, serial_number,
      processor, ram, storage, os, installation_date, operational_status, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Working', 1)
  `);

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const seedTx = db.transaction(() => {
    const usersSeed: Array<[string, string, string, 'hod' | 'faculty' | 'technician', string, string]> = [
      ['hod', 'hod@labfix.edu', 'Dr. Sarah Jenkins', 'hod', 'Computer Science & Engineering', '+1 (555) 234-5678'],
      ['faculty', 'faculty@labfix.edu', 'Prof. Alan Turing', 'faculty', 'Computer Science & Engineering', '+1 (555) 345-6789'],
      ['faculty2', 'grace.hopper@labfix.edu', 'Dr. Grace Hopper', 'faculty', 'Information Technology', '+1 (555) 456-7890'],
      ['tech', 'tech@labfix.edu', 'Alex Rivera', 'technician', 'IT Maintenance Operations', '+1 (555) 567-8901'],
      ['tech2', 'tech2@labfix.edu', 'Marcus Vance', 'technician', 'Hardware & Networking', '+1 (555) 678-9012'],
    ];

    for (const [uname, email, fullName, role, dept, phone] of usersSeed) {
      insertUser.run(uname, email, hashPassword(defaultPass), fullName, role, dept, phone);
    }

    const fac1 = db.prepare("SELECT id FROM users WHERE username = 'faculty'").get() as { id: number };
    const fac2 = db.prepare("SELECT id FROM users WHERE username = 'faculty2'").get() as { id: number };
    const hod = db.prepare("SELECT id FROM users WHERE username = 'hod'").get() as { id: number };

    const wingsSeed: Array<[string, string, string]> = [
      ['Wing A', 'A', 'North Academic Block - Computing & Data Sciences'],
      ['Wing B', 'B', 'Central Technology Hub - AI & Software Engineering'],
      ['Wing C', 'C', 'South Engineering Complex - Networking & Cyber Security'],
    ];

    const brands = ['Dell', 'HP', 'Lenovo'];
    const models: Record<string, string> = {
      Dell: 'OptiPlex 7090 Tower',
      HP: 'EliteDesk 800 G6',
      Lenovo: 'ThinkCentre M70q',
    };
    const processors = [
      'Intel Core i7-11700 (8-Core 2.50GHz)',
      'Intel Core i5-11500 (6-Core 2.70GHz)',
      'AMD Ryzen 7 PRO 5750G',
    ];
    const rams = ['16 GB DDR4 3200MHz', '32 GB DDR4 3200MHz', '16 GB DDR4 3200MHz'];
    const storages = ['512 GB M.2 NVMe SSD', '1 TB NVMe SSD', '512 GB NVMe SSD + 1TB HDD'];
    const oses = ['Windows 11 Pro 64-bit', 'Ubuntu 22.04 LTS 64-bit', 'Windows 11 Pro 64-bit'];

    for (const [wName, wCode, wDesc] of wingsSeed) {
      const wingRes = insertWing.run(wName, wCode, wDesc);
      const wingId = Number(wingRes.lastInsertRowid);

      for (const floorNum of [1, 2, 3]) {
        const floorRes = insertFloor.run(wingId, floorNum, `Floor ${floorNum}`);
        const floorId = Number(floorRes.lastInsertRowid);

        for (const labIdx of [1, 2]) {
          const labCode = `${wCode}${floorNum}-0${labIdx}`;
          const labName = `Lab ${labCode}`;
          const dept =
            wCode === 'A'
              ? 'Computer Science & Engineering'
              : wCode === 'B'
              ? 'Information Technology'
              : 'Electronics & Networking';

          const labRes = insertLab.run(
            floorId,
            labCode,
            labName,
            20,
            dept,
            labIdx === 1 ? fac1.id : fac2.id
          );
          const labId = Number(labRes.lastInsertRowid);

          for (let pcIdx = 1; pcIdx <= 20; pcIdx++) {
            const pcNumber = `PC-${String(pcIdx).padStart(2, '0')}`;
            const compIdCode = `COMP-${labCode}-${pcNumber}`;
            const serial = `SN-${wCode}${floorNum}${String(labId).padStart(2, '0')}-${String(pcIdx).padStart(3, '0')}`;
            const brandIdx = (wingId + floorNum + pcIdx) % 3;
            const brand = brands[brandIdx];

            insertComputer.run(
              labId,
              pcNumber,
              compIdCode,
              brand,
              models[brand],
              serial,
              processors[brandIdx],
              rams[brandIdx],
              storages[brandIdx],
              oses[brandIdx],
              '2024-06-15'
            );
          }
        }
      }
    }

    insertAudit.run(
      hod.id,
      'SYSTEM_INITIALIZATION',
      'SYSTEM',
      '0',
      'SQLite database initialized with 3 wings, 9 floors, 18 laboratories, 360 workstations, and 5 campus accounts.',
      '127.0.0.1'
    );
  });

  seedTx();
}

export function resetComplaintsAndRestoreWorkstations(db: Database.Database, actorUserId: number): void {
  const resetTx = db.transaction(() => {
    db.prepare('DELETE FROM maintenance_records').run();
    db.prepare('DELETE FROM sms_logs').run();
    db.prepare('DELETE FROM notifications').run();
    db.prepare('DELETE FROM computer_replacements').run();
    db.prepare('DELETE FROM complaints').run();
    db.prepare('DELETE FROM audit_logs').run();

    // Restore original 360 computers if any were archived/added, or reset status cleanly
    db.prepare(`
      UPDATE computers
      SET operational_status = 'Working',
          is_active = 1,
          last_maintenance_date = NULL,
          decommissioned_at = NULL,
          decommission_reason = NULL
      WHERE pc_number NOT LIKE '%-ARCHIVED'
    `).run();

    db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address)
      VALUES (?, 'DATABASE_RESET', 'SYSTEM', '0', 'Cleared complaint records and restored workstations to Working state.', '127.0.0.1')
    `).run(actorUserId);
  });

  resetTx();
}
