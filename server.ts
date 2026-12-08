import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import {
  getDb,
  verifyPassword,
  resetComplaintsAndRestoreWorkstations,
  type DbUserRow,
} from './server/db.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const ALLOW_DEMO_LOGIN = process.env.ALLOW_DEMO_LOGIN !== 'false';

const ALLOWED_CATEGORIES = new Set([
  'Computer Not Starting',
  'Monitor Problem',
  'Keyboard Problem',
  'Mouse Problem',
  'Internet Problem',
  'Network Problem',
  'Software Problem',
  'Operating System Problem',
  'Slow Performance',
  'Other',
]);

const ALLOWED_PRIORITIES = new Set(['Low', 'Medium', 'High', 'Critical']);

interface SessionPayload {
  uid: number;
  role: 'hod' | 'faculty' | 'technician';
  exp: number;
}

interface AuthedRequest extends Request {
  user?: Omit<DbUserRow, 'password_hash'>;
}

function signToken(user: { id: number; role: 'hod' | 'faculty' | 'technician' }): string {
  const payload: SessionPayload = {
    uid: user.id,
    role: user.role,
    exp: Date.now() + 1000 * 60 * 60 * 24, // 24 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(encoded)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.uid || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function formatNow(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

// Connected SSE Clients
interface SseClient {
  id: string;
  userId: number;
  role: 'hod' | 'faculty' | 'technician';
  res: Response;
}

const sseClients = new Map<string, SseClient>();

function broadcastEvent(eventName: string, payload: Record<string, unknown>): void {
  const dataStr = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [clientId, client] of sseClients.entries()) {
    try {
      client.res.write(dataStr);
    } catch {
      sseClients.delete(clientId);
    }
  }
}

function sanitizeUser(row: DbUserRow): Omit<DbUserRow, 'password_hash'> {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    department: row.department,
    phone: row.phone,
    avatar_url: row.avatar_url,
    created_at: row.created_at,
  };
}

function getJoinedComplaintById(db: ReturnType<typeof getDb>, id: number) {
  return db
    .prepare(`
      SELECT c.*,
             u.full_name as faculty_name,
             u.email as faculty_email,
             t.full_name as technician_name,
             cmp.computer_id_code
      FROM complaints c
      JOIN users u ON c.faculty_id = u.id
      LEFT JOIN users t ON c.assigned_technician_id = t.id
      JOIN computers cmp ON c.computer_id = cmp.id
      WHERE c.id = ?
    `)
    .get(id);
}

function getAllJoinedComplaints(db: ReturnType<typeof getDb>) {
  return db
    .prepare(`
      SELECT c.*,
             u.full_name as faculty_name,
             u.email as faculty_email,
             t.full_name as technician_name,
             cmp.computer_id_code
      FROM complaints c
      JOIN users u ON c.faculty_id = u.id
      LEFT JOIN users t ON c.assigned_technician_id = t.id
      JOIN computers cmp ON c.computer_id = cmp.id
      ORDER BY
        CASE c.status
          WHEN 'Pending' THEN 1
          WHEN 'Accepted' THEN 2
          WHEN 'In Progress' THEN 3
          ELSE 4
        END,
        CASE c.priority
          WHEN 'Critical' THEN 1
          WHEN 'High' THEN 2
          WHEN 'Medium' THEN 3
          ELSE 4
        END,
        c.id DESC
    `)
    .all();
}

function getAllJoinedComputers(db: ReturnType<typeof getDb>) {
  return db
    .prepare(`
      SELECT c.*, l.lab_code, l.name as lab_name, f.name as floor_name, w.name as wing_name
      FROM computers c
      JOIN laboratories l ON c.lab_id = l.id
      JOIN floors f ON l.floor_id = f.id
      JOIN wings w ON f.wing_id = w.id
      ORDER BY c.id ASC
    `)
    .all();
}

async function startServer() {
  const db = getDb();
  const app = express();

  app.use(express.json({ limit: '1mb' }));

  // Healthcheck
  app.get('/api/health', (_req: Request, res: Response) => {
    const counts = db.prepare('SELECT COUNT(*) as computers FROM computers').get() as { computers: number };
    res.json({ ok: true, database: 'sqlite', computers: counts.computers });
  });

  // Auth middleware for protected routes
  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken;

    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const payload = verifyToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid) as DbUserRow | undefined;
    if (!userRow) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }

    req.user = sanitizeUser(userRow);
    next();
  }

  // --- AUTH ROUTES ---

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const userRow = db
      .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)')
      .get(username, username) as DbUserRow | undefined;

    if (!userRow || !userRow.password_hash || !verifyPassword(password, userRow.password_hash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const user = sanitizeUser(userRow);
    const token = signToken(user);
    res.json({ token, user });
  });

  app.post('/api/auth/demo-login', (req: Request, res: Response) => {
    if (!ALLOW_DEMO_LOGIN) {
      res.status(403).json({ error: 'Demo quick login is disabled.' });
      return;
    }
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const userId = typeof req.body?.userId === 'number' ? req.body.userId : null;

    let userRow: DbUserRow | undefined;
    if (userId) {
      userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUserRow | undefined;
    } else if (username) {
      userRow = db
        .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)')
        .get(username) as DbUserRow | undefined;
    }

    if (!userRow) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const user = sanitizeUser(userRow);
    const token = signToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  // --- SSE LIVE NOTIFICATION STREAM ---

  app.get('/api/events', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const clientId = `${user.id}-${crypto.randomUUID()}`;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ clientId, role: user.role })}\n\n`);
    sseClients.set(clientId, { id: clientId, userId: user.id, role: user.role, res });

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(clientId);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(clientId);
    });
  });

  // --- BOOTSTRAP DATA FROM SQLITE ---

  app.get('/api/bootstrap', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;

    const users = db
      .prepare('SELECT id, username, email, full_name, role, department, phone, avatar_url, created_at FROM users ORDER BY id ASC')
      .all();
    const wings = db.prepare('SELECT * FROM wings ORDER BY code ASC').all();
    const floors = db.prepare('SELECT * FROM floors ORDER BY wing_id ASC, floor_number ASC').all();
    const laboratories = db.prepare('SELECT * FROM laboratories ORDER BY lab_code ASC').all();
    const computers = getAllJoinedComputers(db);
    const complaints = getAllJoinedComplaints(db);

    const maintenanceRecords = db
      .prepare(`
        SELECT m.*, u.full_name as technician_name, c.complaint_code
        FROM maintenance_records m
        JOIN users u ON m.technician_id = u.id
        JOIN complaints c ON m.complaint_id = c.id
        ORDER BY m.completed_at DESC, m.id DESC
      `)
      .all();

    const notifications = db
      .prepare(`
        SELECT * FROM notifications
        ORDER BY id DESC
        LIMIT 50
      `)
      .all();

    const auditLogs = db
      .prepare(`
        SELECT a.*, u.full_name as user_name, u.role as user_role
        FROM audit_logs a
        LEFT JOIN users u ON a.user_id = u.id
        ORDER BY a.id DESC
        LIMIT 100
      `)
      .all();

    const smsLogs = db
      .prepare(`
        SELECT s.*, c.complaint_code
        FROM sms_logs s
        LEFT JOIN complaints c ON s.complaint_id = c.id
        ORDER BY s.id DESC
        LIMIT 100
      `)
      .all();

    const replacements = db.prepare('SELECT * FROM computer_replacements ORDER BY id DESC').all();

    res.json({
      users,
      wings,
      floors,
      laboratories,
      computers,
      complaints,
      maintenanceRecords,
      notifications,
      auditLogs,
      smsLogs,
      replacements,
    });
  });

  // --- USER PHONE UPDATE ---

  app.patch('/api/users/me/phone', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    if (!phone || phone.length < 5 || phone.length > 30) {
      res.status(400).json({ error: 'Please provide a valid phone number.' });
      return;
    }

    db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, user.id);
    db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address)
      VALUES (?, 'UPDATE_PHONE', 'USER', ?, ?, ?)
    `).run(user.id, String(user.id), `Updated SMS alert phone number to ${phone}`, req.ip || '127.0.0.1');

    broadcastEvent('data_updated', { type: 'user_updated', userId: user.id });
    res.json({ success: true, phone });
  });

  // --- NOTIFICATIONS ---

  app.post('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification id.' });
      return;
    }

    db.prepare(`
      UPDATE notifications
      SET is_read = 1
      WHERE id = ?
    `).run(id);

    res.json({ success: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (_req: AuthedRequest, res: Response) => {
    db.prepare(`
      UPDATE notifications
      SET is_read = 1
    `).run();

    res.json({ success: true });
  });

  // --- COMPLAINTS LIFECYCLE ---

  app.post('/api/complaints', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const computerId = Number(req.body?.computer_id);
    const problemCategory = typeof req.body?.problem_category === 'string' ? req.body.problem_category.trim() : '';
    const priority = typeof req.body?.priority === 'string' ? req.body.priority.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const rawAttachment = typeof req.body?.attachment_filename === 'string' ? req.body.attachment_filename.trim() : '';
    const attachmentFilename = rawAttachment ? path.basename(rawAttachment).slice(0, 120) : null;

    if (!Number.isInteger(computerId) || computerId <= 0) {
      res.status(400).json({ error: 'Valid computer workstation selection is required.' });
      return;
    }
    if (!ALLOWED_CATEGORIES.has(problemCategory)) {
      res.status(400).json({ error: 'Invalid problem category selected.' });
      return;
    }
    if (!ALLOWED_PRIORITIES.has(priority)) {
      res.status(400).json({ error: 'Invalid priority level selected.' });
      return;
    }
    if (!description || description.length < 5) {
      res.status(400).json({ error: 'Please provide a detailed problem description (at least 5 characters).' });
      return;
    }

    const computer = db
      .prepare(`
        SELECT c.*, l.lab_code, l.name as lab_name, f.name as floor_name, w.name as wing_name
        FROM computers c
        JOIN laboratories l ON c.lab_id = l.id
        JOIN floors f ON l.floor_id = f.id
        JOIN wings w ON f.wing_id = w.id
        WHERE c.id = ?
      `)
      .get(computerId) as
      | {
          id: number;
          pc_number: string;
          computer_id_code: string;
          operational_status: string;
          is_active: number;
          lab_code: string;
          lab_name: string;
          floor_name: string;
          wing_name: string;
        }
      | undefined;

    if (!computer) {
      res.status(404).json({ error: 'Selected computer workstation does not exist.' });
      return;
    }
    if (computer.operational_status === 'Decommissioned' || !computer.is_active) {
      res.status(400).json({ error: 'Decommissioned workstations cannot accept new fault reports.' });
      return;
    }

    const nowStr = formatNow();

    const createTx = db.transaction(() => {
      // Generate guaranteed unique complaint ID
      const row = db.prepare('SELECT COALESCE(MAX(id), 0) as max_id FROM complaints').get() as { max_id: number };
      let nextSeq = row.max_id + 1001;
      let complaintCode = `LF-${nextSeq}`;
      const checkStmt = db.prepare('SELECT id FROM complaints WHERE complaint_code = ?');
      while (checkStmt.get(complaintCode)) {
        nextSeq += 1;
        complaintCode = `LF-${nextSeq}`;
      }

      const compInsert = db
        .prepare(`
          INSERT INTO complaints (
            complaint_code, faculty_id, computer_id,
            wing_name, floor_name, lab_code, lab_name, pc_number,
            problem_category, priority, description, attachment_filename,
            status, reported_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
        `)
        .run(
          complaintCode,
          user.id,
          computer.id,
          computer.wing_name,
          computer.floor_name,
          computer.lab_code,
          computer.lab_name,
          computer.pc_number,
          problemCategory,
          priority,
          description,
          attachmentFilename,
          nowStr
        );

      const complaintId = Number(compInsert.lastInsertRowid);

      // Update workstation status
      db.prepare("UPDATE computers SET operational_status = 'Fault Reported' WHERE id = ?").run(computer.id);

      // Create immediate Technician & HOD notifications
      const notifStmt = db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
      `);

      const shortDesc = description.length > 100 ? `${description.slice(0, 97)}...` : description;

      notifStmt.run(
        null,
        'technician',
        complaintId,
        `New ${priority} Fault: ${complaintCode}`,
        `${computer.wing_name} • ${computer.floor_name} • ${computer.lab_code} (${computer.pc_number}) — ${problemCategory}: ${shortDesc}`,
        'tech-dashboard',
        'complaint_new',
        nowStr
      );

      notifStmt.run(
        null,
        'hod',
        complaintId,
        `New Complaint Filed: ${complaintCode}`,
        `Priority: ${priority} | ${computer.lab_code} (${computer.pc_number}) — ${problemCategory}`,
        'hod-complaints',
        'complaint_new',
        nowStr
      );

      // Dispatch SMS logs for all technicians in DB
      const technicians = db
        .prepare("SELECT id, full_name, phone FROM users WHERE role = 'technician'")
        .all() as Array<{ id: number; full_name: string; phone: string }>;

      const smsStmt = db.prepare(`
        INSERT INTO sms_logs (
          complaint_id, recipient_user_id, recipient_name, recipient_phone,
          message, gateway_provider, status, response_data, sent_at
        ) VALUES (?, ?, ?, ?, ?, 'SIMULATED-TELCO-GATEWAY', 'DELIVERED', ?, ?)
      `);

      technicians.forEach((tech, idx) => {
        const msg = `[LabFix Alert] ${priority.toUpperCase()} FAULT ${complaintCode} in ${computer.wing_name}, ${computer.floor_name}, ${computer.lab_code} (${computer.pc_number}). Issue: ${problemCategory} — ${shortDesc}. Reported by ${user.full_name}.`;
        smsStmt.run(
          complaintId,
          tech.id,
          tech.full_name,
          tech.phone,
          msg,
          JSON.stringify({ status: 'delivered', msg_id: `sms_${Date.now()}_${idx}` }),
          nowStr
        );
      });

      // Audit Log
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
        VALUES (?, 'REPORT_FAULT', 'COMPLAINT', ?, ?, ?, ?)
      `).run(
        user.id,
        String(complaintId),
        `Raised ${complaintCode} for ${computer.computer_id_code} (${computer.wing_name} > ${computer.floor_name} > ${computer.lab_code} > ${computer.pc_number}) [${problemCategory}, ${priority}]`,
        req.ip || '127.0.0.1',
        nowStr
      );

      return complaintId;
    });

    const newComplaintId = createTx();
    const createdComplaint = getJoinedComplaintById(db, newComplaintId);

    broadcastEvent('complaint_created', {
      complaint: createdComplaint,
      title: `New ${priority} Fault Reported`,
      message: `${computer.wing_name} • ${computer.floor_name} • ${computer.lab_code} (${computer.pc_number}) — ${problemCategory}`,
    });

    res.status(201).json({ complaint: createdComplaint });
  });

  app.post('/api/complaints/:id/accept', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const complaintId = Number(req.params.id);
    if (!Number.isInteger(complaintId) || complaintId <= 0) {
      res.status(400).json({ error: 'Invalid complaint ID.' });
      return;
    }

    const nowStr = formatNow();

    const acceptTx = db.transaction(() => {
      const existing = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId) as
        | {
            id: number;
            complaint_code: string;
            faculty_id: number;
            status: string;
            lab_code: string;
            pc_number: string;
          }
        | undefined;

      if (!existing) {
        return { ok: false, code: 404, message: 'Complaint not found.' };
      }
      if (existing.status !== 'Pending') {
        return {
          ok: false,
          code: 409,
          message: `Complaint already claimed or processed (Current status: ${existing.status}).`,
        };
      }

      const upd = db
        .prepare(`
          UPDATE complaints
          SET status = 'Accepted', assigned_technician_id = ?, accepted_at = ?
          WHERE id = ? AND status = 'Pending'
        `)
        .run(user.id, nowStr, complaintId);

      if (upd.changes === 0) {
        return { ok: false, code: 409, message: 'Conflict: another technician claimed this ticket.' };
      }

      // Mark technician new-fault alerts for this ticket as read
      db.prepare(`
        UPDATE notifications SET is_read = 1
        WHERE complaint_id = ? AND target_role = 'technician'
      `).run(complaintId);

      // Notify Faculty
      db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (?, 'faculty', ?, ?, ?, 'faculty-complaints', 'complaint_assigned', 0, ?)
      `).run(
        existing.faculty_id,
        complaintId,
        `Complaint Accepted (${existing.complaint_code})`,
        `${user.full_name} accepted your ticket for ${existing.lab_code} (${existing.pc_number}) and will attend shortly.`,
        nowStr
      );

      // Notify HOD
      db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (NULL, 'hod', ?, ?, ?, 'hod-complaints', 'complaint_assigned', 0, ?)
      `).run(
        complaintId,
        `Ticket Accepted: ${existing.complaint_code}`,
        `Technician ${user.full_name} claimed ${existing.complaint_code} (${existing.lab_code} • ${existing.pc_number}).`,
        nowStr
      );

      // Audit log
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
        VALUES (?, 'ACCEPT_COMPLAINT', 'COMPLAINT', ?, ?, ?, ?)
      `).run(
        user.id,
        String(complaintId),
        `Technician ${user.full_name} accepted ticket ${existing.complaint_code}`,
        req.ip || '127.0.0.1',
        nowStr
      );

      return { ok: true, code: 200, message: 'Complaint accepted successfully.' };
    });

    const result = acceptTx();
    if (!result.ok) {
      res.status(result.code).json({ error: result.message });
      return;
    }

    const updated = getJoinedComplaintById(db, complaintId);
    broadcastEvent('complaint_updated', {
      complaint: updated,
      action: 'Accepted',
      message: `${user.full_name} accepted ticket ${(updated as { complaint_code: string }).complaint_code}.`,
    });

    res.json({ success: true, complaint: updated, message: result.message });
  });

  app.post('/api/complaints/:id/start', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const complaintId = Number(req.params.id);
    if (!Number.isInteger(complaintId) || complaintId <= 0) {
      res.status(400).json({ error: 'Invalid complaint ID.' });
      return;
    }

    const nowStr = formatNow();

    const startTx = db.transaction(() => {
      const existing = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId) as
        | {
            id: number;
            complaint_code: string;
            faculty_id: number;
            computer_id: number;
            assigned_technician_id: number | null;
            status: string;
            lab_code: string;
            pc_number: string;
          }
        | undefined;

      if (!existing) {
        return { ok: false, code: 404, message: 'Complaint not found.' };
      }
      if (existing.status !== 'Accepted' && existing.status !== 'Pending') {
        return { ok: false, code: 400, message: `Cannot start repair on complaint with status ${existing.status}.` };
      }

      db.prepare(`
        UPDATE complaints
        SET status = 'In Progress',
            assigned_technician_id = COALESCE(assigned_technician_id, ?),
            accepted_at = COALESCE(accepted_at, ?)
        WHERE id = ?
      `).run(user.id, nowStr, complaintId);

      db.prepare("UPDATE computers SET operational_status = 'Under Repair' WHERE id = ?").run(existing.computer_id);

      // Notify Faculty
      db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (?, 'faculty', ?, ?, ?, 'faculty-complaints', 'complaint_in_progress', 0, ?)
      `).run(
        existing.faculty_id,
        complaintId,
        `Repair In Progress (${existing.complaint_code})`,
        `${user.full_name} is actively diagnosing ${existing.lab_code} (${existing.pc_number}).`,
        nowStr
      );

      // Audit
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
        VALUES (?, 'START_REPAIR', 'COMPLAINT', ?, ?, ?, ?)
      `).run(
        user.id,
        String(complaintId),
        `Technician ${user.full_name} started hardware repair on ${existing.complaint_code}`,
        req.ip || '127.0.0.1',
        nowStr
      );

      return { ok: true, code: 200, message: 'Repair marked In Progress.' };
    });

    const result = startTx();
    if (!result.ok) {
      res.status(result.code).json({ error: result.message });
      return;
    }

    const updated = getJoinedComplaintById(db, complaintId);
    broadcastEvent('complaint_updated', {
      complaint: updated,
      action: 'In Progress',
      message: `${user.full_name} started repair on ${(updated as { complaint_code: string }).complaint_code}.`,
    });

    res.json({ success: true, complaint: updated, message: result.message });
  });

  app.post('/api/complaints/:id/resolve', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const complaintId = Number(req.params.id);
    if (!Number.isInteger(complaintId) || complaintId <= 0) {
      res.status(400).json({ error: 'Invalid complaint ID.' });
      return;
    }

    const diagnosis = typeof req.body?.diagnosis === 'string' ? req.body.diagnosis.trim() : '';
    const actionTaken = typeof req.body?.action_taken === 'string' ? req.body.action_taken.trim() : '';
    const partsReplaced = typeof req.body?.parts_replaced === 'string' ? req.body.parts_replaced.trim() : 'None';
    const solutionDescription =
      typeof req.body?.solution_description === 'string' ? req.body.solution_description.trim() : '';
    const repairNotes = typeof req.body?.repair_notes === 'string' ? req.body.repair_notes.trim() : '';
    const compStatus =
      req.body?.computer_operational_status === 'Repaired' ? 'Repaired' : 'Working';

    if (!diagnosis || !actionTaken || !solutionDescription) {
      res.status(400).json({ error: 'Diagnosis, Action Taken, and Solution Description are required.' });
      return;
    }

    const nowStr = formatNow();

    const resolveTx = db.transaction(() => {
      const existing = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId) as
        | {
            id: number;
            complaint_code: string;
            faculty_id: number;
            computer_id: number;
            assigned_technician_id: number | null;
            accepted_at: string | null;
            status: string;
            lab_code: string;
            pc_number: string;
          }
        | undefined;

      if (!existing) {
        return { ok: false, code: 404, message: 'Complaint not found.' };
      }
      if (existing.status === 'Resolved' || existing.status === 'Closed') {
        return { ok: false, code: 400, message: 'Complaint is already resolved.' };
      }

      db.prepare(`
        UPDATE complaints
        SET status = 'Resolved',
            resolved_at = ?,
            assigned_technician_id = COALESCE(assigned_technician_id, ?)
        WHERE id = ?
      `).run(nowStr, user.id, complaintId);

      db.prepare(`
        INSERT INTO maintenance_records (
          complaint_id, computer_id, technician_id, diagnosis, action_taken,
          parts_replaced, solution_description, repair_notes, started_at, completed_at, verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Verified')
      `).run(
        complaintId,
        existing.computer_id,
        user.id,
        diagnosis,
        actionTaken,
        partsReplaced || 'None',
        solutionDescription,
        repairNotes,
        existing.accepted_at || nowStr,
        nowStr
      );

      db.prepare(`
        UPDATE computers
        SET operational_status = ?, last_maintenance_date = ?
        WHERE id = ?
      `).run(compStatus, nowStr, existing.computer_id);

      const shortSol = solutionDescription.length > 75 ? `${solutionDescription.slice(0, 72)}...` : solutionDescription;

      db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (?, 'faculty', ?, ?, ?, 'faculty-complaints', 'complaint_resolved', 0, ?)
      `).run(
        existing.faculty_id,
        complaintId,
        `Problem Resolved: ${existing.complaint_code}`,
        `Issue on ${existing.lab_code} (${existing.pc_number}) resolved. Solution: ${shortSol}`,
        nowStr
      );

      db.prepare(`
        INSERT INTO notifications (user_id, target_role, complaint_id, title, message, link, type, is_read, created_at)
        VALUES (NULL, 'hod', ?, ?, ?, 'hod-complaints', 'complaint_resolved', 0, ?)
      `).run(
        complaintId,
        `Complaint Resolved: ${existing.complaint_code}`,
        `${user.full_name} resolved issue on ${existing.lab_code} (${existing.pc_number}). Status: ${compStatus}.`,
        nowStr
      );

      db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
        VALUES (?, 'RESOLVE_COMPLAINT', 'COMPLAINT', ?, ?, ?, ?)
      `).run(
        user.id,
        String(complaintId),
        `Technician ${user.full_name} marked ${existing.complaint_code} Resolved (Workstation status: ${compStatus})`,
        req.ip || '127.0.0.1',
        nowStr
      );

      return { ok: true, code: 200, message: 'Complaint successfully marked as resolved.' };
    });

    const result = resolveTx();
    if (!result.ok) {
      res.status(result.code).json({ error: result.message });
      return;
    }

    const updated = getJoinedComplaintById(db, complaintId);
    broadcastEvent('complaint_updated', {
      complaint: updated,
      action: 'Resolved',
      message: `${(updated as { complaint_code: string }).complaint_code} resolved by ${user.full_name}.`,
    });

    res.json({ success: true, complaint: updated, message: result.message });
  });

  // --- INVENTORY ROUTES ---

  app.post('/api/computers', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const labId = Number(req.body?.lab_id);
    const pcNumber = typeof req.body?.pc_number === 'string' ? req.body.pc_number.trim() : '';
    const compCode = typeof req.body?.computer_id_code === 'string' ? req.body.computer_id_code.trim() : '';
    const brand = typeof req.body?.brand === 'string' ? req.body.brand.trim() : '';
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    const serialNumber = typeof req.body?.serial_number === 'string' ? req.body.serial_number.trim() : '';
    const processor = typeof req.body?.processor === 'string' ? req.body.processor.trim() : 'Intel Core i7-11700';
    const ram = typeof req.body?.ram === 'string' ? req.body.ram.trim() : '16 GB DDR4';
    const storage = typeof req.body?.storage === 'string' ? req.body.storage.trim() : '512 GB NVMe SSD';
    const os = typeof req.body?.os === 'string' ? req.body.os.trim() : 'Windows 11 Pro 64-bit';
    const installDate = typeof req.body?.installation_date === 'string' ? req.body.installation_date.trim() : formatNow().split(' ')[0];

    if (!Number.isInteger(labId) || !pcNumber || !compCode || !brand || !model || !serialNumber) {
      res.status(400).json({ error: 'All mandatory workstation fields are required.' });
      return;
    }

    try {
      const insertRes = db
        .prepare(`
          INSERT INTO computers (
            lab_id, pc_number, computer_id_code, brand, model, serial_number,
            processor, ram, storage, os, installation_date, operational_status, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Working', 1)
        `)
        .run(labId, pcNumber, compCode, brand, model, serialNumber, processor, ram, storage, os, installDate);

      const newId = Number(insertRes.lastInsertRowid);
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address)
        VALUES (?, 'CREATE_COMPUTER', 'COMPUTER', ?, ?, ?)
      `).run(user.id, String(newId), `Added workstation ${compCode} (${brand} ${model})`, req.ip || '127.0.0.1');

      const created = db
        .prepare(`
          SELECT c.*, l.lab_code, l.name as lab_name, f.name as floor_name, w.name as wing_name
          FROM computers c
          JOIN laboratories l ON c.lab_id = l.id
          JOIN floors f ON l.floor_id = f.id
          JOIN wings w ON f.wing_id = w.id
          WHERE c.id = ?
        `)
        .get(newId);

      broadcastEvent('inventory_updated', { computer: created });
      res.status(201).json({ computer: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to insert workstation.';
      res.status(400).json({ error: msg.includes('UNIQUE') ? 'Computer ID, Serial Number, or Lab/PC slot already exists.' : msg });
    }
  });

  app.post('/api/computers/:id/decommission', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const compId = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    if (!Number.isInteger(compId) || !reason) {
      res.status(400).json({ error: 'Valid workstation ID and decommission reason are required.' });
      return;
    }

    const comp = db.prepare('SELECT * FROM computers WHERE id = ?').get(compId) as
      | { id: number; computer_id_code: string; serial_number: string }
      | undefined;

    if (!comp) {
      res.status(404).json({ error: 'Workstation not found.' });
      return;
    }

    const nowStr = formatNow();
    db.prepare(`
      UPDATE computers
      SET operational_status = 'Decommissioned', is_active = 0, decommissioned_at = ?, decommission_reason = ?
      WHERE id = ?
    `).run(nowStr, reason, compId);

    db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
      VALUES (?, 'DECOMMISSION_COMPUTER', 'COMPUTER', ?, ?, ?, ?)
    `).run(
      user.id,
      String(compId),
      `Decommissioned ${comp.computer_id_code} (SN: ${comp.serial_number}). Reason: ${reason}`,
      req.ip || '127.0.0.1',
      nowStr
    );

    broadcastEvent('inventory_updated', { computerId: compId });
    res.json({ success: true });
  });

  app.post('/api/computers/:id/replace', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const oldCompId = Number(req.params.id);
    const newCode = typeof req.body?.computer_id_code === 'string' ? req.body.computer_id_code.trim() : '';
    const brand = typeof req.body?.brand === 'string' ? req.body.brand.trim() : '';
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    const serialNumber = typeof req.body?.serial_number === 'string' ? req.body.serial_number.trim() : '';
    const processor = typeof req.body?.processor === 'string' ? req.body.processor.trim() : '';
    const ram = typeof req.body?.ram === 'string' ? req.body.ram.trim() : '';
    const storage = typeof req.body?.storage === 'string' ? req.body.storage.trim() : '';
    const os = typeof req.body?.os === 'string' ? req.body.os.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';

    if (!Number.isInteger(oldCompId) || !newCode || !serialNumber || !reason) {
      res.status(400).json({ error: 'New Computer ID Code, Serial Number, and Reason are required.' });
      return;
    }

    const oldComp = db.prepare('SELECT * FROM computers WHERE id = ?').get(oldCompId) as
      | { id: number; lab_id: number; pc_number: string; computer_id_code: string; serial_number: string }
      | undefined;

    if (!oldComp) {
      res.status(404).json({ error: 'Target computer not found.' });
      return;
    }

    const nowStr = formatNow();
    const installDate = nowStr.split(' ')[0];

    try {
      const newCompId = db.transaction(() => {
        const archivedPc = `${oldComp.pc_number}-ARCHIVED-${oldComp.id}`;
        db.prepare(`
          UPDATE computers
          SET pc_number = ?, operational_status = 'Decommissioned', is_active = 0,
              decommissioned_at = ?, decommission_reason = ?
          WHERE id = ?
        `).run(archivedPc, nowStr, `Replaced by new hardware: ${reason}`, oldComp.id);

        const ins = db
          .prepare(`
            INSERT INTO computers (
              lab_id, pc_number, computer_id_code, brand, model, serial_number,
              processor, ram, storage, os, installation_date, operational_status, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Working', 1)
          `)
          .run(oldComp.lab_id, oldComp.pc_number, newCode, brand, model, serialNumber, processor, ram, storage, os, installDate);

        const createdId = Number(ins.lastInsertRowid);

        db.prepare(`
          INSERT INTO computer_replacements (old_computer_id, new_computer_id, replacement_date, reason, performed_by_user_id, notes)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(oldComp.id, createdId, nowStr, reason, user.id, notes);

        db.prepare(`
          INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at)
          VALUES (?, 'REPLACE_COMPUTER', 'COMPUTER', ?, ?, ?, ?)
        `).run(
          user.id,
          String(createdId),
          `Replaced ${oldComp.computer_id_code} (Old SN: ${oldComp.serial_number}) with ${newCode} (New SN: ${serialNumber}). Reason: ${reason}`,
          req.ip || '127.0.0.1',
          nowStr
        );

        return createdId;
      })();

      const created = db
        .prepare(`
          SELECT c.*, l.lab_code, l.name as lab_name, f.name as floor_name, w.name as wing_name
          FROM computers c
          JOIN laboratories l ON c.lab_id = l.id
          JOIN floors f ON l.floor_id = f.id
          JOIN wings w ON f.wing_id = w.id
          WHERE c.id = ?
        `)
        .get(newCompId);

      broadcastEvent('inventory_updated', { computer: created });
      res.status(201).json({ computer: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Replacement failed.';
      res.status(400).json({ error: msg.includes('UNIQUE') ? 'New Computer ID or Serial Number already exists.' : msg });
    }
  });

  // --- ADMIN RESET ---

  app.post('/api/admin/reset', requireAuth, (req: AuthedRequest, res: Response) => {
    resetComplaintsAndRestoreWorkstations(db, req.user!.id);
    broadcastEvent('system_reset', { message: 'Database reset to clean baseline state.' });
    res.json({ success: true });
  });

  // --- VITE / STATIC FRONTEND SERVING ---

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('{*splat}', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LabFix server listening on http://0.0.0.0:${PORT} (SQLite: labfix.db)`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LabFix server:', err);
  process.exit(1);
});
