import crypto from 'node:crypto';
import { Router } from 'express';
import type { Response } from 'express';
import {
  getSupabaseClient,
  getSupabaseJwksUrl,
  handleDbError,
  isJwksConfigured,
  isSupabaseConfigured,
  resolveSupabaseKey,
  resolveSupabaseUrl
} from './supabase.ts';
import {
  formatEducatorNameServer,
  hashPassword,
  hashProvisionalPassword,
  isProvisionalPasswordHash,
  requireAuth,
  requireDirectionScope,
  requirePasswordChangeAuth,
  requireRole,
  resolveDirectionScope,
  signSessionToken,
  verifyPassword
} from './auth.ts';
import type { AuthRequest, PortalRole, SessionUser } from './auth.ts';
import {
  alterFactPlusDocument,
  createFactPlusDocument,
  isFactPlusConfigured,
  listFactPlusDocuments,
  parseFactPlusImportFile,
  runLocalFiscalValidation,
  sendFactPlusDocument,
  viewFactPlusDocument
} from './factplus.ts';
import type { FactPlusDocType, FactPlusParsedDocument } from './factplus.ts';
import {
  dispatchGuardianInvoiceNotification,
  ensureVapidKeysInDb,
  getVapidKeys,
  subscribeNotificationStream
} from './notifications.ts';
import {
  generateStudentsGuardiansTemplateBuffer,
  MAX_EXCEL_ROWS,
  normalizeGuardianRelationship,
  parseExcelOrCsvUpload
} from './excelImport.ts';
import { sortClassroomsByTypeAndName } from '../src/utils/classroomSort.ts';

function normalizeRoleInput(role?: string): PortalRole {
  if (role === 'admin') return 'admin';
  if (role === 'educador' || role === 'professor') return 'educador';
  return 'pais';
}

const PENDING_EMAIL_DOMAIN = 'pendente.local';

function isPendingGeneratedEmail(email?: string | null): boolean {
  return typeof email === 'string' && email.trim().toLowerCase().endsWith(`@${PENDING_EMAIL_DOMAIN}`);
}

function buildPendingEmail(name: string): string {
  const slug =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 32) || 'utilizador';
  const suffix = crypto.randomBytes(3).toString('hex');
  return `sem-email.${slug}.${suffix}@${PENDING_EMAIL_DOMAIN}`;
}

function deriveNameFromEmailAddress(email: string): string {
  const local = email.split('@')[0] || '';
  const cleaned = local.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase()).slice(0, 140);
}

function sendDbError(res: Response, error: unknown, fallback: string): void {
  const { status, message } = handleDbError(error, fallback);
  res.status(status).json({ error: message });
}

const GUARDIAN_REL_CONFIG_KEY = 'guardian_relationships_map';
const GUARDIAN_PHONE_CONFIG_KEY = 'guardian_phones_map';

interface GuardianRelationshipStore {
  students: Record<string, string>;
  users: Record<string, string>;
}

interface GuardianPhoneStore {
  students: Record<string, string>;
}

const inMemoryRelMap: GuardianRelationshipStore = {
  students: {},
  users: {}
};

const inMemoryPhoneMap: GuardianPhoneStore = {
  students: {}
};

function isMissingOptionalStudentColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code ?? '');
  const msg = String((err as { message?: unknown }).message ?? '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /guardian_relationship|guardian_phone/i.test(msg)
  );
}

function parseRelationshipFromTitle(title?: string | null): string | null {
  if (typeof title !== 'string') return null;
  const match = title.match(/^Encarregado\s*\(([^)]+)\)$/i);
  return match && match[1] ? match[1].trim() : null;
}

function normalizeRelationshipInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const norm = normalizeGuardianRelationship(raw);
  return norm ? norm.slice(0, 60) : null;
}

function normalizePhoneInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 40) : null;
}

async function loadRelationshipStore(
  supabase: ReturnType<typeof getSupabaseClient>
): Promise<GuardianRelationshipStore> {
  const merged: GuardianRelationshipStore = {
    students: { ...inMemoryRelMap.students },
    users: { ...inMemoryRelMap.users }
  };
  try {
    const { data, error } = await supabase
      .from('portal_config')
      .select('value')
      .eq('key', GUARDIAN_REL_CONFIG_KEY)
      .maybeSingle();
    if (!error && data?.value && typeof data.value === 'object') {
      const val = data.value as { students?: unknown; users?: unknown };
      if (val.students && typeof val.students === 'object') {
        for (const [k, v] of Object.entries(val.students as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) {
            merged.students[k] = v.trim();
            inMemoryRelMap.students[k] = v.trim();
          }
        }
      }
      if (val.users && typeof val.users === 'object') {
        for (const [k, v] of Object.entries(val.users as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) {
            merged.users[k] = v.trim();
            inMemoryRelMap.users[k] = v.trim();
          }
        }
      }
    }
  } catch {
    // Ignore if portal_config is unavailable
  }
  return merged;
}

async function loadPhoneStore(
  supabase: ReturnType<typeof getSupabaseClient>
): Promise<GuardianPhoneStore> {
  const merged: GuardianPhoneStore = {
    students: { ...inMemoryPhoneMap.students }
  };
  try {
    const { data, error } = await supabase
      .from('portal_config')
      .select('value')
      .eq('key', GUARDIAN_PHONE_CONFIG_KEY)
      .maybeSingle();
    if (!error && data?.value && typeof data.value === 'object') {
      const val = data.value as { students?: unknown };
      if (val.students && typeof val.students === 'object') {
        for (const [k, v] of Object.entries(val.students as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) {
            merged.students[k] = v.trim();
            inMemoryPhoneMap.students[k] = v.trim();
          }
        }
      }
    }
  } catch {
    // Ignore if portal_config is unavailable
  }
  return merged;
}

async function saveRelationshipEntries(
  supabase: ReturnType<typeof getSupabaseClient>,
  updates: {
    students?: Record<string, string | null>;
    users?: Record<string, string | null>;
  }
): Promise<void> {
  const store = await loadRelationshipStore(supabase);
  if (updates.students) {
    for (const [id, rel] of Object.entries(updates.students)) {
      if (rel) {
        store.students[id] = rel;
        inMemoryRelMap.students[id] = rel;
      } else {
        delete store.students[id];
        delete inMemoryRelMap.students[id];
      }
    }
  }
  if (updates.users) {
    for (const [id, rel] of Object.entries(updates.users)) {
      if (rel) {
        store.users[id] = rel;
        inMemoryRelMap.users[id] = rel;
      } else {
        delete store.users[id];
        delete inMemoryRelMap.users[id];
      }
    }
  }
  try {
    await supabase.from('portal_config').upsert(
      {
        key: GUARDIAN_REL_CONFIG_KEY,
        value: store
      },
      { onConflict: 'key' }
    );
  } catch {
    // Keep memory store if portal_config upsert fails
  }
}

async function saveStudentPhoneEntries(
  supabase: ReturnType<typeof getSupabaseClient>,
  updates: Record<string, string | null>
): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  const store = await loadPhoneStore(supabase);
  for (const [id, phone] of Object.entries(updates)) {
    if (phone) {
      store.students[id] = phone;
      inMemoryPhoneMap.students[id] = phone;
    } else {
      delete store.students[id];
      delete inMemoryPhoneMap.students[id];
    }
  }
  try {
    await supabase.from('portal_config').upsert(
      {
        key: GUARDIAN_PHONE_CONFIG_KEY,
        value: store
      },
      { onConflict: 'key' }
    );
  } catch {
    // Keep memory store if portal_config upsert fails
  }
}

function attachRelationshipsToStudents<T extends Record<string, unknown>>(
  students: T[],
  store: GuardianRelationshipStore,
  phoneStore?: GuardianPhoneStore,
  userPhoneById?: Map<string, string>
): Array<T & { guardian_relationship: string | null; guardian_phone: string | null }> {
  return students.map((st) => {
    const id = String(st.id ?? '');
    const existingRel =
      typeof st.guardian_relationship === 'string' && st.guardian_relationship.trim()
        ? st.guardian_relationship.trim()
        : null;
    const existingPhone =
      typeof st.guardian_phone === 'string' && st.guardian_phone.trim()
        ? st.guardian_phone.trim()
        : null;
    const guardianUserId = st.guardian_user_id ? String(st.guardian_user_id) : '';
    const linkedPhone =
      guardianUserId && userPhoneById ? userPhoneById.get(guardianUserId) ?? null : null;
    return {
      ...st,
      guardian_relationship: existingRel ?? (id ? store.students[id] ?? null : null),
      guardian_phone:
        existingPhone ?? (id && phoneStore ? phoneStore.students[id] ?? null : null) ?? linkedPhone
    };
  });
}

function attachRelationshipsToUsers<T extends Record<string, unknown>>(
  users: T[],
  store: GuardianRelationshipStore
): Array<T & { guardian_relationship: string | null }> {
  return users.map((u) => {
    const id = String(u.id ?? '');
    const existing =
      typeof u.guardian_relationship === 'string' && u.guardian_relationship.trim()
        ? u.guardian_relationship.trim()
        : null;
    const fromStore = id ? store.users[id] ?? null : null;
    const fromTitle = u.role === 'pais' ? parseRelationshipFromTitle(u.title as string | null) : null;
    return {
      ...u,
      guardian_relationship: existing ?? fromStore ?? fromTitle
    };
  });
}

const ALLOWED_ANNOUNCEMENT_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/png',
  'image/jpeg',
  'image/webp'
]);

const MAX_ANNOUNCEMENT_FILE_BYTES = 3 * 1024 * 1024; // 3 MB

function sanitizeAnnouncementFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() || 'circular-documento';
  const cleaned = base.replace(/[^\w.\-\s()]/g, '_').trim();
  return (cleaned || 'circular-documento').slice(0, 140);
}

function parseValidatedAnnouncementAttachment(input: unknown): {
  name: string;
  type: string;
  size: number;
  dataUrl: string;
} | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as { name?: unknown; type?: unknown; dataUrl?: unknown };
  if (typeof obj.name !== 'string' || typeof obj.dataUrl !== 'string') {
    throw new Error('Dados do documento anexo inválidos.');
  }
  const match = obj.dataUrl.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Formato do ficheiro inválido. Utilize PDF, Word, TXT ou imagem.');
  }
  const mime = match[1].toLowerCase();
  if (!ALLOWED_ANNOUNCEMENT_MIME_TYPES.has(mime)) {
    throw new Error('Tipo de ficheiro não permitido. Aceite apenas PDF, DOC, DOCX, TXT, PNG, JPG ou WEBP.');
  }
  const byteSize = Buffer.byteLength(match[2], 'base64');
  if (byteSize <= 0 || byteSize > MAX_ANNOUNCEMENT_FILE_BYTES) {
    throw new Error('O documento excede o limite máximo de 3 MB.');
  }

  return {
    name: sanitizeAnnouncementFilename(obj.name),
    type: mime,
    size: byteSize,
    dataUrl: `data:${mime};base64,${match[2]}`
  };
}

function stripAnnouncementAttachmentData<T extends Record<string, unknown>>(row: T): Omit<T, 'attachment_data'> {
  if (!row || typeof row !== 'object') return row;
  const { attachment_data: _omitted, ...rest } = row;
  return rest;
}

const DEFAULT_PORTAL_PASSWORD_CONFIG_KEY = 'default_first_login_password';
let cachedDefaultPortalPassword: string | null = null;

function generateReadableDefaultPassword(): string {
  const digits = crypto.randomInt(100000, 999999);
  return `Mayelin@${digits}`;
}

async function ensureDefaultPortalPassword(
  supabase?: ReturnType<typeof getSupabaseClient>,
  options: { rotate?: boolean } = {}
): Promise<{ password: string; source: 'env' | 'database' | 'memory'; lockedByEnv: boolean }> {
  const envPwd = process.env.DEFAULT_PORTAL_PASSWORD?.trim();
  if (envPwd && envPwd.length >= 8) {
    cachedDefaultPortalPassword = envPwd;
    return { password: envPwd, source: 'env', lockedByEnv: true };
  }

  if (!options.rotate && cachedDefaultPortalPassword) {
    return { password: cachedDefaultPortalPassword, source: 'memory', lockedByEnv: false };
  }

  if (supabase && !options.rotate) {
    try {
      const { data: existing, error } = await supabase
        .from('portal_config')
        .select('value')
        .eq('key', DEFAULT_PORTAL_PASSWORD_CONFIG_KEY)
        .maybeSingle();

      if (!error) {
        const storedPwd = (existing?.value as { password?: unknown } | null)?.password;
        if (typeof storedPwd === 'string' && storedPwd.length >= 8) {
          cachedDefaultPortalPassword = storedPwd;
          return { password: storedPwd, source: 'database', lockedByEnv: false };
        }
      }
    } catch {
      // Fall back to generating below
    }
  }

  const nextPassword = generateReadableDefaultPassword();
  cachedDefaultPortalPassword = nextPassword;

  if (supabase) {
    try {
      const { error } = await supabase.from('portal_config').upsert(
        {
          key: DEFAULT_PORTAL_PASSWORD_CONFIG_KEY,
          value: {
            password: nextPassword,
            updatedAt: new Date().toISOString()
          }
        },
        { onConflict: 'key' }
      );
      if (!error) {
        return { password: nextPassword, source: 'database', lockedByEnv: false };
      }
    } catch {
      // Return memory-backed fallback if portal_config is not created yet
    }
  }

  return { password: nextPassword, source: 'memory', lockedByEnv: false };
}

export function createApiRouter(): Router {
  const router = Router();

  // ============================================================================
  // PUBLIC HEALTH & AUTH STATUS
  // ============================================================================
  router.get('/health', async (_req, res) => {
    const hasUrl = Boolean(resolveSupabaseUrl());
    const hasKey = Boolean(resolveSupabaseKey());
    const configured = hasUrl && hasKey;
    const jwksConfigured = isJwksConfigured() || Boolean(getSupabaseJwksUrl());

    if (!configured) {
      res.json({ ok: true, supabaseConfigured: false, schemaReady: false, jwksConfigured, hasUrl, hasKey });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase.from('portal_users').select('id', { count: 'exact', head: true });
      if (error) {
        res.json({ ok: true, supabaseConfigured: true, schemaReady: false, jwksConfigured, hasUrl, hasKey });
        return;
      }
      res.json({ ok: true, supabaseConfigured: true, schemaReady: true, jwksConfigured, hasUrl, hasKey });
    } catch {
      res.json({ ok: true, supabaseConfigured: true, schemaReady: false, jwksConfigured, hasUrl, hasKey });
    }
  });

  router.get('/auth/status', async (_req, res) => {
    const hasUrl = Boolean(resolveSupabaseUrl());
    const hasKey = Boolean(resolveSupabaseKey());
    const supabaseConfigured = hasUrl && hasKey;
    if (!supabaseConfigured) {
      res.json({
        supabaseConfigured: false,
        schemaReady: false,
        needsInitialSetup: false,
        hasUrl,
        hasKey
      });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { count, error } = await supabase
        .from('portal_users')
        .select('id', { count: 'exact', head: true });

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205') {
          res.json({
            supabaseConfigured: true,
            schemaReady: false,
            needsInitialSetup: false
          });
          return;
        }
        throw error;
      }

      // Ensure Web Push VAPID key pair exists inside portal_config when schema is ready
      ensureVapidKeysInDb(supabase).catch(() => {});

      res.json({
        supabaseConfigured: true,
        schemaReady: true,
        needsInitialSetup: (count ?? 0) === 0
      });
    } catch (error) {
      sendDbError(res, error, 'Não foi possível verificar o estado da autenticação.');
    }
  });

  // One-time atomic initial administrator claim when portal_users is empty
  router.post('/auth/setup-admin', async (req, res) => {
    const { name, email, password, nif } = req.body ?? {};
    if (
      typeof name !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !name.trim() ||
      !email.includes('@') ||
      password.length < 8
    ) {
      res.status(400).json({
        error: 'Informe nome completo, e-mail válido e uma palavra-passe com pelo menos 8 caracteres.'
      });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { count, error: countError } = await supabase
        .from('portal_users')
        .select('id', { count: 'exact', head: true });

      if (countError) throw countError;
      if ((count ?? 0) > 0) {
        res.status(409).json({
          error: 'O administrador inicial já foi configurado. Inicie sessão com as suas credenciais.'
        });
        return;
      }

      const cleanName = name.trim();
      const cleanEmail = email.trim().toLowerCase();
      const passwordHash = hashPassword(password);

      const { data: created, error: insertError } = await supabase
        .from('portal_users')
        .insert({
          name: cleanName,
          email: cleanEmail,
          password_hash: passwordHash,
          role: 'admin',
          title: 'Direcção Geral & Conselho Executivo',
          avatar_letter: cleanName.charAt(0).toUpperCase(),
          nif: typeof nif === 'string' && nif.trim() ? nif.trim() : null,
          access_level: 'Direcção Geral',
          department: 'Direcção Geral & Administração',
          two_factor_enabled: true,
          status: 'Ativo',
          last_access: 'Sessão Ativa Agora'
        })
        .select('id, name, email, role, title, access_level, department, avatar_letter, nif')
        .single();

      if (insertError) throw insertError;

      const user: SessionUser = {
        id: created.id,
        name: created.name,
        email: created.email,
        role: created.role,
        directionScope: resolveDirectionScope(created),
        title: created.title,
        avatarLetter: created.avatar_letter,
        nif: created.nif || undefined
      };

      const token = signSessionToken(user);
      res.status(201).json({ token, user });
    } catch (error) {
      sendDbError(res, error, 'Erro ao criar administrador inicial.');
    }
  });

  // Real database login
  router.post('/auth/login', async (req, res) => {
    const { identifier, password, role } = req.body ?? {};
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      res.status(400).json({ error: 'Preencha o e-mail/NIF e a palavra-passe.' });
      return;
    }

    const cleanIdentifier = identifier.trim().toLowerCase();

    try {
      const supabase = getSupabaseClient();
      const isEmail = cleanIdentifier.includes('@');
      const query = supabase
        .from('portal_users')
        .select('id, name, email, password_hash, role, title, access_level, department, avatar_letter, nif, status');

      const { data: userRow, error } = isEmail
        ? await query.eq('email', cleanIdentifier).maybeSingle()
        : await query.eq('nif', identifier.trim()).maybeSingle();

      if (error) throw error;

      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        res.status(401).json({ error: 'Credenciais inválidas. Verifique o e-mail/NIF e a palavra-passe.' });
        return;
      }

      if (userRow.status !== 'Ativo') {
        res.status(403).json({ error: 'Este acesso encontra-se temporariamente suspenso pela Direcção Geral.' });
        return;
      }

      if (typeof role === 'string' && role.trim()) {
        const requestedRole = normalizeRoleInput(role);
        if (userRow.role !== requestedRole) {
          res.status(403).json({
            error: `Esta conta pertence ao perfil "${userRow.role === 'admin' ? 'Direcção' : userRow.role === 'educador' ? 'Educadora (Tia)' : 'Pais / Encarregados'}". Selecione o separador correspondente.`
          });
          return;
        }
      }

      const requiresPasswordChange = isProvisionalPasswordHash(userRow.password_hash);
      const displayName = userRow.role === 'educador' ? formatEducatorNameServer(userRow.name) : userRow.name;

      await supabase
        .from('portal_users')
        .update({
          last_access: requiresPasswordChange
            ? '1.º Acesso (Aguarda nova palavra-passe)'
            : `Hoje, ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`
        })
        .eq('id', userRow.id);

      const sessionUser: SessionUser = {
        id: userRow.id,
        name: displayName,
        email: userRow.email,
        role: userRow.role,
        directionScope: resolveDirectionScope(userRow),
        title: userRow.title,
        avatarLetter: userRow.avatar_letter,
        nif: userRow.nif || undefined,
        mustChangePassword: requiresPasswordChange
      };

      // Provisional default passwords only get a short-lived restricted token to update their password
      const token = signSessionToken(sessionUser, requiresPasswordChange ? 60 * 15 : 60 * 60 * 12);
      res.json({ token, user: sessionUser, requiresPasswordChange });
    } catch (error) {
      sendDbError(res, error, 'Erro ao autenticar utilizador.');
    }
  });

  // Mandatory password update on first login with provisional/default password
  router.post('/auth/first-login-password', requirePasswordChangeAuth, async (req: AuthRequest, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || !currentPassword) {
      res.status(400).json({ error: 'Informe a palavra-passe padrão ou provisória atual.' });
      return;
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      res.status(400).json({ error: 'A nova palavra-passe deve ter pelo menos 8 caracteres.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data: userRow, error } = await supabase
        .from('portal_users')
        .select('id, name, email, password_hash, role, title, access_level, department, avatar_letter, nif, status')
        .eq('id', req.user!.id)
        .maybeSingle();

      if (error) throw error;
      if (!userRow) {
        res.status(404).json({ error: 'Utilizador não encontrado.' });
        return;
      }
      if (userRow.status !== 'Ativo') {
        res.status(403).json({ error: 'Este acesso encontra-se temporariamente suspenso pela Direcção Geral.' });
        return;
      }

      if (!verifyPassword(currentPassword, userRow.password_hash)) {
        res.status(401).json({ error: 'A palavra-passe padrão informada está incorreta.' });
        return;
      }

      const defaultInfo = await ensureDefaultPortalPassword(supabase);
      if (newPassword === defaultInfo.password || verifyPassword(newPassword, userRow.password_hash)) {
        res.status(400).json({
          error: 'A nova palavra-passe deve ser pessoal e diferente da palavra-passe padrão de primeiro acesso.'
        });
        return;
      }

      const permanentHash = hashPassword(newPassword);
      const accessLabel = `Hoje, ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`;
      const { error: updateErr } = await supabase
        .from('portal_users')
        .update({
          password_hash: permanentHash,
          last_access: accessLabel
        })
        .eq('id', userRow.id);

      if (updateErr) throw updateErr;

      const displayName = userRow.role === 'educador' ? formatEducatorNameServer(userRow.name) : userRow.name;
      const sessionUser: SessionUser = {
        id: userRow.id,
        name: displayName,
        email: userRow.email,
        role: userRow.role,
        directionScope: resolveDirectionScope(userRow),
        title: userRow.title,
        avatarLetter: userRow.avatar_letter,
        nif: userRow.nif || undefined,
        mustChangePassword: false
      };

      const token = signSessionToken(sessionUser);
      res.json({ token, user: sessionUser, requiresPasswordChange: false });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar a palavra-passe no primeiro login.');
    }
  });

  router.get('/auth/me', requirePasswordChangeAuth, (req: AuthRequest, res) => {
    res.json({ user: req.user });
  });

  // ============================================================================
  // PUBLIC VISIT APPOINTMENT (LANDING PAGE)
  // ============================================================================
  router.post('/appointments', async (req, res) => {
    const { ageGroup, shift, parentName, childName, whatsapp, email, date, time, notes } = req.body ?? {};
    if (
      !['bercario', 'maternal', 'jardim'].includes(ageGroup) ||
      !['matutino', 'vespertino', 'integral'].includes(shift) ||
      typeof parentName !== 'string' ||
      !parentName.trim() ||
      typeof childName !== 'string' ||
      !childName.trim() ||
      typeof whatsapp !== 'string' ||
      !whatsapp.trim() ||
      typeof email !== 'string' ||
      !email.includes('@') ||
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ||
      typeof time !== 'string' ||
      !/^\d{2}:\d{2}$/.test(time.trim())
    ) {
      res.status(400).json({ error: 'Dados do agendamento inválidos ou incompletos.' });
      return;
    }

    const [yr, mo, dy] = date.trim().split('-').map(Number);
    const parsedDate = new Date(yr, mo - 1, dy);
    if (
      parsedDate.getFullYear() !== yr ||
      parsedDate.getMonth() !== mo - 1 ||
      parsedDate.getDate() !== dy
    ) {
      res.status(400).json({ error: 'Data de visita inválida.' });
      return;
    }

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (date.trim() < todayStr) {
      res.status(400).json({ error: 'Não é possível agendar visitas em dias passados.' });
      return;
    }

    const dayOfWeek = parsedDate.getDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      res.status(400).json({ error: 'Agendamentos disponíveis apenas de segunda a sexta-feira (sem finais de semana).' });
      return;
    }

    const [hr, min] = time.trim().split(':').map(Number);
    const totalMinutes = hr * 60 + min;
    if (!Number.isFinite(hr) || !Number.isFinite(min) || hr > 23 || min > 59 || totalMinutes < 8 * 60 || totalMinutes > 17 * 60 + 30) {
      res.status(400).json({ error: 'Horário fora do período de atendimento para visitas (08:00 às 17:30).' });
      return;
    }

    if (date.trim() === todayStr && totalMinutes <= now.getHours() * 60 + now.getMinutes()) {
      res.status(400).json({ error: 'Este horário já passou para a data de hoje. Selecione um horário futuro.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('visit_appointments')
        .insert({
          age_group: ageGroup,
          shift,
          parent_name: parentName.trim(),
          child_name: childName.trim(),
          whatsapp: whatsapp.trim(),
          email: email.trim().toLowerCase(),
          visit_date: date.trim(),
          visit_time: time.trim(),
          notes: typeof notes === 'string' ? notes.trim() : null,
          status: 'Agendada'
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ appointment: data });
    } catch (error) {
      sendDbError(res, error, 'Não foi possível registar o agendamento de visita.');
    }
  });

  // ============================================================================
  // ADMIN WORKSPACE ROUTES
  // ============================================================================
  router.get('/admin/overview', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (_req: AuthRequest, res) => {
    try {
      const supabase = getSupabaseClient();
      ensureVapidKeysInDb(supabase).catch(() => {});
      const [classesRes, financeRes, staffRes, announcementsRes, appointmentsRes, studentsRes, pickupsRes, expensesRes] =
        await Promise.all([
          supabase.from('classrooms').select('*').order('created_at', { ascending: true }),
          supabase.from('financial_records').select('*').order('created_at', { ascending: false }),
          supabase
            .from('portal_users')
            .select('id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at')
            .order('created_at', { ascending: false }),
          supabase.from('announcements').select('*').order('created_at', { ascending: false }),
          supabase.from('visit_appointments').select('*').order('created_at', { ascending: false }),
          supabase.from('students').select('*').order('student_number', { ascending: true }),
          supabase.from('pickup_authorizations').select('*').order('created_at', { ascending: false }),
          supabase.from('financial_expenses').select('*').order('created_at', { ascending: false })
        ]);

      for (const r of [classesRes, financeRes, staffRes, announcementsRes, appointmentsRes, studentsRes, pickupsRes]) {
        if (r.error) throw r.error;
      }

      let expensesData = expensesRes.data ?? [];
      let expensesSchemaReady = true;
      if (expensesRes.error) {
        const code = (expensesRes.error as { code?: string }).code;
        if (code === '42P01' || code === 'PGRST205') {
          expensesData = [];
          expensesSchemaReady = false;
        } else {
          throw expensesRes.error;
        }
      }

      const [relStore, phoneStore] = await Promise.all([
        loadRelationshipStore(supabase),
        loadPhoneStore(supabase)
      ]);
      const userPhoneById = new Map<string, string>();
      for (const u of staffRes.data ?? []) {
        if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
          userPhoneById.set(String(u.id), u.phone.trim());
        }
      }

      res.json({
        classrooms: sortClassroomsByTypeAndName(classesRes.data ?? []),
        financialRecords: financeRes.data ?? [],
        expenses: expensesData,
        expensesSchemaReady,
        staffList: attachRelationshipsToUsers(staffRes.data ?? [], relStore),
        announcements: (announcementsRes.data ?? []).map((a) => stripAnnouncementAttachmentData(a)),
        appointments: appointmentsRes.data ?? [],
        students: attachRelationshipsToStudents(studentsRes.data ?? [], relStore, phoneStore, userPhoneById),
        pickupAuthorizations: pickupsRes.data ?? []
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao carregar dados administrativos do Supabase.');
    }
  });

  router.post('/admin/classrooms', requireAuth, requireRole(['admin']), requireDirectionScope(['geral', 'pedagogica']), async (req: AuthRequest, res) => {
    const { name, cycle, capacity, leadTeacher, room, schedule, ratio, subjects } = req.body ?? {};
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      typeof cycle !== 'string' ||
      !cycle.trim() ||
      typeof leadTeacher !== 'string' ||
      !leadTeacher.trim()
    ) {
      res.status(400).json({ error: 'Nome da turma, ciclo e educadora titular são obrigatórios.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const cleanTeacher = formatEducatorNameServer(leadTeacher);
      const parsedCap = Math.max(1, Number(capacity) || 18);

      const { data, error } = await supabase
        .from('classrooms')
        .insert({
          name: name.trim(),
          cycle: cycle.trim(),
          capacity: parsedCap,
          enrolled: 0,
          ratio: typeof ratio === 'string' && ratio.trim() ? ratio.trim() : '1:6 (Tia Educadora + Auxiliar)',
          lead_teacher: cleanTeacher,
          subjects: Array.isArray(subjects) && subjects.length > 0
            ? subjects.map(String)
            : ['Desenvolvimento Sensorial', 'Socialização Lúdica', 'Expressão Criativa'],
          room: typeof room === 'string' && room.trim() ? room.trim() : 'Pavilhão Infantil',
          schedule: typeof schedule === 'string' && schedule.trim() ? schedule.trim() : '07:30 - 18:30 (Integral/Semi)'
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ classroom: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao criar turma.');
    }
  });

  router.delete(
    '/admin/classrooms/:id',
    requireAuth,
    requireRole(['admin']),
    requireDirectionScope(['geral', 'pedagogica']),
    async (req: AuthRequest, res) => {
      const { id } = req.params;
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (typeof id !== 'string' || !uuidRe.test(id)) {
        res.status(400).json({ error: 'Identificador de turma inválido.' });
        return;
      }

      const rawTargetId =
        typeof req.body?.targetClassroomId === 'string'
          ? req.body.targetClassroomId.trim()
          : typeof req.query.targetClassroomId === 'string'
          ? req.query.targetClassroomId.trim()
          : '';

      if (rawTargetId && (!uuidRe.test(rawTargetId) || rawTargetId === id)) {
        res.status(400).json({ error: 'Turma de destino inválida para transferência dos alunos.' });
        return;
      }

      try {
        const supabase = getSupabaseClient();
        const { data: classroom, error: classErr } = await supabase
          .from('classrooms')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (classErr) throw classErr;
        if (!classroom) {
          res.status(404).json({ error: 'Turma não encontrada.' });
          return;
        }

        let targetClassroom: Record<string, unknown> | null = null;
        if (rawTargetId) {
          const { data: targetRow, error: targetErr } = await supabase
            .from('classrooms')
            .select('*')
            .eq('id', rawTargetId)
            .maybeSingle();
          if (targetErr) throw targetErr;
          if (!targetRow) {
            res.status(404).json({ error: 'Turma de destino não encontrada.' });
            return;
          }
          targetClassroom = targetRow;
        }

        const [byIdRes, byNameRes] = await Promise.all([
          supabase.from('students').select('id').eq('classroom_id', id),
          supabase.from('students').select('id').eq('classroom_name', classroom.name)
        ]);
        if (byIdRes.error) throw byIdRes.error;
        if (byNameRes.error) throw byNameRes.error;

        const affectedStudentIds = Array.from(
          new Set([
            ...(byIdRes.data ?? []).map((s) => String(s.id)),
            ...(byNameRes.data ?? []).map((s) => String(s.id))
          ])
        );

        let updatedTargetClassroom: Record<string, unknown> | null = null;
        if (affectedStudentIds.length > 0) {
          if (targetClassroom) {
            const { error: moveErr } = await supabase
              .from('students')
              .update({
                classroom_id: String(targetClassroom.id),
                classroom_name: String(targetClassroom.name),
                cycle: String(targetClassroom.cycle),
                teacher_name: String(targetClassroom.lead_teacher)
              })
              .in('id', affectedStudentIds);
            if (moveErr) throw moveErr;

            const { count: newEnrolledCount, error: countErr } = await supabase
              .from('students')
              .select('id', { count: 'exact', head: true })
              .eq('classroom_name', String(targetClassroom.name));
            if (countErr) throw countErr;

            const { data: refreshedTarget, error: updTargetErr } = await supabase
              .from('classrooms')
              .update({ enrolled: newEnrolledCount ?? affectedStudentIds.length })
              .eq('id', String(targetClassroom.id))
              .select('*')
              .single();
            if (updTargetErr) throw updTargetErr;
            updatedTargetClassroom = refreshedTarget;
          } else {
            const { error: unassignErr } = await supabase
              .from('students')
              .update({
                classroom_id: null,
                classroom_name: 'A definir'
              })
              .in('id', affectedStudentIds);
            if (unassignErr) throw unassignErr;
          }
        }

        const { error: delErr } = await supabase.from('classrooms').delete().eq('id', id);
        if (delErr) throw delErr;

        res.json({
          ok: true,
          deletedId: id,
          deletedName: classroom.name,
          reassignedCount: affectedStudentIds.length,
          targetClassroom: updatedTargetClassroom ?? targetClassroom
        });
      } catch (error) {
        sendDbError(res, error, 'Erro ao eliminar turma.');
      }
    }
  );

  function resolveStaffRoleMetadata(accessRole: unknown, rawName: string, guardianRelationship?: unknown) {
    const isEducadora = accessRole === 'Educadora (Tia)' || accessRole === 'educador';
    const isParent = accessRole === 'Pais' || accessRole === 'pais';
    const isPedagogica =
      accessRole === 'Direcção Pedagógica' ||
      accessRole === 'Direção Pedagógica' ||
      accessRole === 'pedagogica';
    const portalRole: PortalRole = isEducadora ? 'educador' : isParent ? 'pais' : 'admin';
    const formattedName = isEducadora ? formatEducatorNameServer(rawName) : rawName.trim();
    const normalizedRel = isParent ? normalizeRelationshipInput(guardianRelationship) : null;

    const roleTitle = isEducadora
      ? 'Educadora de Infância (Tia)'
      : isParent
      ? normalizedRel
        ? `Encarregado (${normalizedRel})`
        : 'Encarregado de Educação'
      : isPedagogica
      ? 'Direcção Pedagógica'
      : accessRole === 'Portaria'
      ? 'Agente de Portaria & Segurança'
      : accessRole === 'SPO'
      ? 'Técnico de Psicologia (SPO)'
      : 'Direcção Geral & Administração';

    const department = isEducadora
      ? 'Corpo de Educadoras (Tias)'
      : isParent
      ? 'Famílias & Encarregados'
      : isPedagogica
      ? 'Direcção Pedagógica & Coordenação Curricular'
      : accessRole === 'Portaria'
      ? 'Operações e Segurança'
      : accessRole === 'SPO'
      ? 'SPO (Serviço de Psicologia e Orientação)'
      : 'Direcção Geral & Gestão Financeira';

    const accessLevel = isEducadora
      ? 'Educadora (Tia)'
      : isParent
      ? 'Encarregado'
      : isPedagogica
      ? 'Direcção Pedagógica'
      : accessRole === 'Portaria'
      ? 'Portaria / Segurança'
      : accessRole === 'SPO'
      ? 'SPO (Dados Sensíveis)'
      : 'Direcção Geral';

    return {
      isEducadora,
      portalRole,
      formattedName,
      guardianRelationship: normalizedRel,
      roleTitle,
      department,
      accessLevel
    };
  }

  router.get('/admin/staff/default-password', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (_req: AuthRequest, res) => {
    try {
      const supabase = isSupabaseConfigured() ? getSupabaseClient() : undefined;
      const info = await ensureDefaultPortalPassword(supabase);
      res.json({
        defaultPassword: info.password,
        source: info.source,
        lockedByEnv: info.lockedByEnv
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao obter palavra-passe padrão de primeiro acesso.');
    }
  });

  router.post('/admin/staff/default-password/rotate', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (_req: AuthRequest, res) => {
    try {
      const supabase = isSupabaseConfigured() ? getSupabaseClient() : undefined;
      const info = await ensureDefaultPortalPassword(supabase, { rotate: true });
      res.json({
        defaultPassword: info.password,
        source: info.source,
        lockedByEnv: info.lockedByEnv
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao gerar nova palavra-passe padrão de primeiro acesso.');
    }
  });

  router.post('/admin/staff', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const {
      name,
      email,
      password,
      accessRole,
      guardianRelationship,
      nif,
      phone,
      useDefaultPassword,
      requirePasswordChange
    } = req.body ?? {};
    const wantsDefaultPassword = Boolean(useDefaultPassword) || (typeof password !== 'string' || password.length === 0);
    const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const hasEmail = rawEmail.length > 0;

    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({
        error: 'O nome completo é obrigatório.'
      });
      return;
    }

    if (hasEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      res.status(400).json({
        error: 'O formato do e-mail informado é inválido.'
      });
      return;
    }

    if (!wantsDefaultPassword && (typeof password !== 'string' || password.length < 8)) {
      res.status(400).json({
        error: 'A palavra-passe deve ter pelo menos 8 caracteres (ou utilize a palavra-passe padrão).'
      });
      return;
    }

    const meta = resolveStaffRoleMetadata(accessRole, name, guardianRelationship);
    const finalEmail = hasEmail ? rawEmail : buildPendingEmail(meta.formattedName);
    const missingEmail = !hasEmail;

    try {
      const supabase = getSupabaseClient();
      const defaultInfo = await ensureDefaultPortalPassword(supabase);
      const effectivePassword = wantsDefaultPassword ? defaultInfo.password : String(password);
      const isProvisional = Boolean(
        wantsDefaultPassword ||
          requirePasswordChange ||
          effectivePassword === defaultInfo.password
      );
      const storedHash = isProvisional
        ? hashProvisionalPassword(effectivePassword)
        : hashPassword(effectivePassword);

      const baseInsertPayload = {
        name: meta.formattedName,
        email: finalEmail,
        password_hash: storedHash,
        role: meta.portalRole,
        title: meta.roleTitle,
        avatar_letter: meta.formattedName.charAt(0).toUpperCase(),
        nif: typeof nif === 'string' && nif.trim() ? nif.trim() : null,
        phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
        access_level: meta.accessLevel,
        department: meta.department,
        two_factor_enabled: true,
        status: 'Ativo',
        last_access: missingEmail
          ? 'Cadastro incompleto (falta e-mail)'
          : isProvisional
          ? 'Aguarda 1.º acesso (Palavra-passe padrão)'
          : 'Conta criada (Pronta para login)'
      };

      const selectCols =
        'id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at';

      let { data, error } = await supabase
        .from('portal_users')
        .insert({
          ...baseInsertPayload,
          guardian_relationship: meta.guardianRelationship
        })
        .select(selectCols)
        .single();

      if (error && isMissingOptionalStudentColumnError(error)) {
        const retry = await supabase
          .from('portal_users')
          .insert(baseInsertPayload)
          .select(selectCols)
          .single();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;

      if (data?.id && meta.guardianRelationship) {
        await saveRelationshipEntries(supabase, {
          users: { [String(data.id)]: meta.guardianRelationship }
        });
      }

      res.status(201).json({
        staff: {
          ...data,
          guardian_relationship: meta.guardianRelationship
        },
        isProvisional,
        missingEmail,
        temporaryPassword:
          isProvisional && (wantsDefaultPassword || effectivePassword === defaultInfo.password)
            ? defaultInfo.password
            : undefined
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao cadastrar utilizador.');
    }
  });

  router.patch('/admin/staff/:id', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const {
      name,
      email,
      password,
      accessRole,
      guardianRelationship,
      nif,
      phone,
      resetToDefaultPassword,
      requirePasswordChange
    } = req.body ?? {};

    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'O nome completo é obrigatório.' });
      return;
    }

    const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const hasEmail = rawEmail.length > 0;
    if (hasEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      res.status(400).json({ error: 'O formato do e-mail informado é inválido.' });
      return;
    }

    const wantsDefaultReset = Boolean(resetToDefaultPassword);
    const trimmedPassword = typeof password === 'string' ? password.trim() : '';
    if (!wantsDefaultReset && trimmedPassword.length > 0 && trimmedPassword.length < 8) {
      res.status(400).json({ error: 'A nova palavra-passe deve ter pelo menos 8 caracteres.' });
      return;
    }

    const meta = resolveStaffRoleMetadata(accessRole, name, guardianRelationship);

    if (req.user?.id === id && (meta.portalRole !== 'admin' || meta.accessLevel === 'Direcção Pedagógica')) {
      res.status(400).json({
        error: 'Não é possível alterar o seu próprio perfil para fora da Direcção Geral.'
      });
      return;
    }

    if (req.user?.id === id && wantsDefaultReset) {
      res.status(400).json({
        error: 'Não é possível repor a sua própria sessão ativa para palavra-passe provisória.'
      });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data: existingUser, error: existingErr } = await supabase
        .from('portal_users')
        .select('id, email, last_access')
        .eq('id', id)
        .maybeSingle();

      if (existingErr) throw existingErr;
      if (!existingUser) {
        res.status(404).json({ error: 'Utilizador não encontrado.' });
        return;
      }

      const resolvedEmail = hasEmail
        ? rawEmail
        : isPendingGeneratedEmail(existingUser.email)
        ? existingUser.email
        : buildPendingEmail(meta.formattedName);

      const baseUpdates: Record<string, unknown> = {
        name: meta.formattedName,
        email: resolvedEmail,
        role: meta.portalRole,
        title: meta.roleTitle,
        avatar_letter: meta.formattedName.charAt(0).toUpperCase(),
        nif: typeof nif === 'string' && nif.trim() ? nif.trim() : null,
        phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
        access_level: meta.accessLevel,
        department: meta.department
      };

      if (hasEmail && !isPendingGeneratedEmail(resolvedEmail) && typeof existingUser.last_access === 'string' && existingUser.last_access.includes('Cadastro incompleto')) {
        baseUpdates.last_access = 'Aguarda 1.º acesso (Palavra-passe padrão)';
      }

      let isProvisional = false;
      let temporaryPassword: string | undefined;

      if (wantsDefaultReset) {
        const defaultInfo = await ensureDefaultPortalPassword(supabase);
        baseUpdates.password_hash = hashProvisionalPassword(defaultInfo.password);
        baseUpdates.last_access = 'Aguarda 1.º acesso (Palavra-passe padrão)';
        isProvisional = true;
        temporaryPassword = defaultInfo.password;
      } else if (trimmedPassword.length >= 8) {
        const defaultInfo = await ensureDefaultPortalPassword(supabase);
        isProvisional = Boolean(requirePasswordChange || trimmedPassword === defaultInfo.password);
        baseUpdates.password_hash = isProvisional
          ? hashProvisionalPassword(trimmedPassword)
          : hashPassword(trimmedPassword);
        if (isProvisional) {
          baseUpdates.last_access = 'Aguarda 1.º acesso (Palavra-passe padrão)';
          if (trimmedPassword === defaultInfo.password) {
            temporaryPassword = defaultInfo.password;
          }
        }
      }

      const selectCols =
        'id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at';

      let { data, error } = await supabase
        .from('portal_users')
        .update({
          ...baseUpdates,
          guardian_relationship: meta.guardianRelationship
        })
        .eq('id', id)
        .select(selectCols)
        .maybeSingle();

      if (error && isMissingOptionalStudentColumnError(error)) {
        const retry = await supabase
          .from('portal_users')
          .update(baseUpdates)
          .eq('id', id)
          .select(selectCols)
          .maybeSingle();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'Utilizador não encontrado.' });
        return;
      }

      await saveRelationshipEntries(supabase, {
        users: { [String(data.id)]: meta.guardianRelationship }
      });

      res.json({
        staff: {
          ...data,
          guardian_relationship: meta.guardianRelationship
        },
        isProvisional,
        temporaryPassword
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar dados do utilizador.');
    }
  });

  router.patch('/admin/staff/:id/status', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!['Ativo', 'Revogado'].includes(status)) {
      res.status(400).json({ error: 'Estado inválido.' });
      return;
    }
    if (req.user?.id === id && status === 'Revogado') {
      res.status(400).json({ error: 'Não pode revogar a sua própria sessão de administrador.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('portal_users')
        .update({ status })
        .eq('id', id)
        .select('id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at')
        .single();

      if (error) throw error;
      res.json({ staff: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar estado do utilizador.');
    }
  });

  router.post('/admin/students', requireAuth, requireRole(['admin']), requireDirectionScope(['geral', 'pedagogica']), async (req: AuthRequest, res) => {
    const {
      name,
      classroomName,
      age,
      responsibleName,
      guardianRelationship,
      guardianEmail,
      guardianPhone,
      allergies,
      medications
    } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'O nome da criança é obrigatório.' });
      return;
    }

    const rawClassroom = typeof classroomName === 'string' ? classroomName.trim().slice(0, 100) : '';
    const isRealClassroom = Boolean(rawClassroom && rawClassroom.toLowerCase() !== 'a definir');
    const finalClassroomName = isRealClassroom ? rawClassroom : 'A definir';
    const finalAge = typeof age === 'string' && age.trim() ? age.trim().slice(0, 60) : 'Não informada';
    const finalRelationship = normalizeRelationshipInput(guardianRelationship);
    const requestedPhone = normalizePhoneInput(guardianPhone);
    const cleanGuardianEmail = typeof guardianEmail === 'string' ? guardianEmail.trim().toLowerCase() : '';
    if (cleanGuardianEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanGuardianEmail)) {
      res.status(400).json({ error: 'O e-mail do encarregado tem formato inválido.' });
      return;
    }

    const derivedResponsible = cleanGuardianEmail ? deriveNameFromEmailAddress(cleanGuardianEmail) : '';
    const finalResponsible = (
      typeof responsibleName === 'string' && responsibleName.trim()
        ? responsibleName.trim()
        : derivedResponsible || 'A definir'
    ).slice(0, 140);

    try {
      const supabase = getSupabaseClient();
      const [classroomRes, { count: studentCount }, guardianRes] = await Promise.all([
        isRealClassroom
          ? supabase.from('classrooms').select('id, cycle, lead_teacher, enrolled').eq('name', finalClassroomName).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase.from('students').select('id', { count: 'exact', head: true }),
        cleanGuardianEmail
          ? supabase.from('portal_users').select('id, phone').eq('email', cleanGuardianEmail).maybeSingle()
          : Promise.resolve({ data: null, error: null })
      ]);

      const cls = classroomRes.data;
      const nextNumber = (studentCount ?? 0) + 1;
      const teacherName = cls?.lead_teacher
        ? formatEducatorNameServer(cls.lead_teacher)
        : isRealClassroom
        ? 'Tia Clara Marques'
        : 'A definir';
      const effectivePhone =
        requestedPhone ??
        (typeof guardianRes.data?.phone === 'string' && guardianRes.data.phone.trim()
          ? guardianRes.data.phone.trim()
          : null);

      const baseStudentInsert = {
        student_number: nextNumber,
        name: name.trim().slice(0, 140),
        classroom_id: cls?.id || null,
        classroom_name: finalClassroomName,
        cycle: cls?.cycle || 'Creche & Educação Infantil',
        age: finalAge,
        avatar_letter: name.trim().charAt(0).toUpperCase() || 'C',
        status: 'Presente',
        guardian_user_id: guardianRes.data?.id || null,
        responsible_name: finalResponsible,
        teacher_name: teacherName,
        allergies: Array.isArray(allergies) ? allergies.map(String).filter(Boolean) : [],
        medications: Array.isArray(medications) ? medications.map(String).filter(Boolean) : []
      };

      let { data, error } = await supabase
        .from('students')
        .insert({
          ...baseStudentInsert,
          guardian_relationship: finalRelationship,
          guardian_phone: effectivePhone
        })
        .select('*')
        .single();

      if (error && isMissingOptionalStudentColumnError(error)) {
        const retry = await supabase
          .from('students')
          .insert(baseStudentInsert)
          .select('*')
          .single();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;

      if (data?.id && finalRelationship) {
        await saveRelationshipEntries(supabase, {
          students: { [String(data.id)]: finalRelationship }
        });
      }
      if (data?.id && effectivePhone) {
        await saveStudentPhoneEntries(supabase, { [String(data.id)]: effectivePhone });
      }
      if (guardianRes.data?.id && requestedPhone && !guardianRes.data.phone) {
        await supabase
          .from('portal_users')
          .update({ phone: requestedPhone })
          .eq('id', guardianRes.data.id);
      }

      if (cls?.id) {
        await supabase
          .from('classrooms')
          .update({ enrolled: (cls.enrolled ?? 0) + 1 })
          .eq('id', cls.id);
      }

      res.status(201).json({
        student: {
          ...data,
          guardian_relationship: finalRelationship,
          guardian_phone: effectivePhone
        }
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao matricular criança.');
    }
  });

  router.patch('/admin/students/:id', requireAuth, requireRole(['admin']), requireDirectionScope(['geral', 'pedagogica']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const {
      name,
      classroomName,
      age,
      responsibleName,
      guardianRelationship,
      guardianEmail,
      guardianPhone,
      allergies,
      medications
    } = req.body ?? {};

    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'O nome da criança é obrigatório.' });
      return;
    }

    const cleanGuardianEmail = typeof guardianEmail === 'string' ? guardianEmail.trim().toLowerCase() : '';
    if (cleanGuardianEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanGuardianEmail)) {
      res.status(400).json({ error: 'O e-mail do encarregado tem formato inválido.' });
      return;
    }

    const rawClassroom = typeof classroomName === 'string' ? classroomName.trim().slice(0, 100) : '';
    const isRealClassroom = Boolean(rawClassroom && rawClassroom.toLowerCase() !== 'a definir');
    const finalClassroomName = isRealClassroom ? rawClassroom : 'A definir';
    const finalAge = typeof age === 'string' && age.trim() ? age.trim().slice(0, 60) : 'Não informada';
    const finalRelationship = normalizeRelationshipInput(guardianRelationship);
    const hasPhoneField = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'guardianPhone');
    const requestedPhone = normalizePhoneInput(guardianPhone);
    const derivedResponsible = cleanGuardianEmail ? deriveNameFromEmailAddress(cleanGuardianEmail) : '';
    const finalResponsible = (
      typeof responsibleName === 'string' && responsibleName.trim()
        ? responsibleName.trim()
        : derivedResponsible || 'A definir'
    ).slice(0, 140);

    try {
      const supabase = getSupabaseClient();
      const { data: existingStudent, error: existingErr } = await supabase
        .from('students')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (existingErr) throw existingErr;
      if (!existingStudent) {
        res.status(404).json({ error: 'Criança não encontrada.' });
        return;
      }

      const [classroomRes, guardianRes, phoneStore] = await Promise.all([
        isRealClassroom
          ? supabase
              .from('classrooms')
              .select('id, name, cycle, lead_teacher, enrolled')
              .eq('name', finalClassroomName)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        cleanGuardianEmail
          ? supabase.from('portal_users').select('id, phone').eq('email', cleanGuardianEmail).maybeSingle()
          : existingStudent.guardian_user_id
          ? supabase.from('portal_users').select('id, phone').eq('id', existingStudent.guardian_user_id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        loadPhoneStore(supabase)
      ]);

      const targetCls = classroomRes.data;
      const teacherName = targetCls?.lead_teacher
        ? formatEducatorNameServer(targetCls.lead_teacher)
        : isRealClassroom
        ? existingStudent.teacher_name && existingStudent.teacher_name !== 'A definir'
          ? existingStudent.teacher_name
          : 'Tia Clara Marques'
        : 'A definir';

      const existingPhoneFallback =
        (typeof existingStudent.guardian_phone === 'string' && existingStudent.guardian_phone.trim()
          ? existingStudent.guardian_phone.trim()
          : null) ??
        phoneStore.students[String(existingStudent.id)] ??
        (typeof guardianRes.data?.phone === 'string' && guardianRes.data.phone.trim()
          ? guardianRes.data.phone.trim()
          : null);
      const effectivePhone = hasPhoneField
        ? requestedPhone
        : existingPhoneFallback;

      const baseUpdates: Record<string, unknown> = {
        name: name.trim().slice(0, 140),
        avatar_letter: name.trim().charAt(0).toUpperCase() || 'C',
        classroom_id: targetCls?.id || null,
        classroom_name: targetCls?.name || finalClassroomName,
        cycle: targetCls?.cycle || existingStudent.cycle || 'Creche & Educação Infantil',
        age: finalAge,
        responsible_name: finalResponsible,
        teacher_name: teacherName,
        guardian_user_id: cleanGuardianEmail
          ? guardianRes.data?.id || existingStudent.guardian_user_id || null
          : existingStudent.guardian_user_id || null,
        allergies: Array.isArray(allergies)
          ? allergies.map(String).filter(Boolean).slice(0, 15)
          : existingStudent.allergies ?? [],
        medications: Array.isArray(medications)
          ? medications.map(String).filter(Boolean).slice(0, 15)
          : existingStudent.medications ?? []
      };

      let { data, error } = await supabase
        .from('students')
        .update({
          ...baseUpdates,
          guardian_relationship: finalRelationship,
          guardian_phone: effectivePhone
        })
        .eq('id', id)
        .select('*')
        .maybeSingle();

      if (error && isMissingOptionalStudentColumnError(error)) {
        const retry = await supabase
          .from('students')
          .update(baseUpdates)
          .eq('id', id)
          .select('*')
          .maybeSingle();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'Criança não encontrada.' });
        return;
      }

      await saveRelationshipEntries(supabase, {
        students: { [String(data.id)]: finalRelationship }
      });
      if (hasPhoneField || effectivePhone) {
        await saveStudentPhoneEntries(supabase, { [String(data.id)]: effectivePhone });
      }
      if (guardianRes.data?.id && requestedPhone && !guardianRes.data.phone) {
        await supabase
          .from('portal_users')
          .update({ phone: requestedPhone })
          .eq('id', guardianRes.data.id);
      }

      const oldClassId = existingStudent.classroom_id ? String(existingStudent.classroom_id) : null;
      const newClassId = targetCls?.id ? String(targetCls.id) : null;
      if (oldClassId !== newClassId) {
        if (oldClassId) {
          const { data: oldCls } = await supabase
            .from('classrooms')
            .select('id, enrolled')
            .eq('id', oldClassId)
            .maybeSingle();
          if (oldCls) {
            await supabase
              .from('classrooms')
              .update({ enrolled: Math.max(0, (oldCls.enrolled ?? 0) - 1) })
              .eq('id', oldCls.id);
          }
        }
        if (newClassId && targetCls) {
          await supabase
            .from('classrooms')
            .update({ enrolled: (targetCls.enrolled ?? 0) + 1 })
            .eq('id', newClassId);
        }
      }

      res.json({
        student: {
          ...data,
          guardian_relationship: finalRelationship,
          guardian_phone: effectivePhone
        }
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar dados da criança.');
    }
  });

  const normalizeExcelLookupKey = (raw: string): string =>
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  router.post('/admin/students/batch', requireAuth, requireRole(['admin']), requireDirectionScope(['geral', 'pedagogica']), async (req: AuthRequest, res) => {
    const { classroomId, classroomName, students: rawStudents } = req.body ?? {};
    if (!Array.isArray(rawStudents) || rawStudents.length === 0) {
      res.status(400).json({ error: 'Informe pelo menos uma criança para matricular na turma.' });
      return;
    }
    if (rawStudents.length > 200) {
      res.status(400).json({ error: 'Máximo de 200 crianças por matrícula em massa.' });
      return;
    }

    const reqClassId = typeof classroomId === 'string' && classroomId.trim() ? classroomId.trim() : '';
    const reqClassName = typeof classroomName === 'string' ? classroomName.trim().slice(0, 100) : '';
    const isPlaceholderClass =
      !reqClassId && (!reqClassName || normalizeExcelLookupKey(reqClassName) === 'a definir');

    // Validate any non-empty guardian emails before touching DB
    for (let idx = 0; idx < rawStudents.length; idx += 1) {
      const item = rawStudents[idx];
      if (!item || typeof item !== 'object') continue;
      const gEmail =
        typeof (item as { guardianEmail?: unknown }).guardianEmail === 'string'
          ? (item as { guardianEmail: string }).guardianEmail.trim().toLowerCase()
          : '';
      if (gEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gEmail)) {
        res.status(400).json({ error: `O e-mail do encarregado na linha ${idx + 1} tem formato inválido.` });
        return;
      }
    }

    try {
      const supabase = getSupabaseClient();
      const [classroomRes, existingStudentsRes, usersRes] = await Promise.all([
        reqClassId
          ? supabase
              .from('classrooms')
              .select('id, name, cycle, lead_teacher, enrolled')
              .eq('id', reqClassId)
              .maybeSingle()
          : !isPlaceholderClass
          ? supabase
              .from('classrooms')
              .select('id, name, cycle, lead_teacher, enrolled')
              .eq('name', reqClassName)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase.from('students').select('id, name, classroom_name, student_number'),
        supabase.from('portal_users').select('id, email, name, role, phone')
      ]);

      if (classroomRes.error) throw classroomRes.error;
      if (existingStudentsRes.error) throw existingStudentsRes.error;
      if (usersRes.error) throw usersRes.error;

      if (reqClassId && !classroomRes.data) {
        res.status(404).json({ error: 'Turma selecionada não encontrada.' });
        return;
      }

      const cls = classroomRes.data;
      const resolvedClassName = cls?.name || (isPlaceholderClass ? 'A definir' : reqClassName);
      const teacherName = cls?.lead_teacher
        ? formatEducatorNameServer(cls.lead_teacher)
        : resolvedClassName !== 'A definir'
        ? 'Tia Clara Marques'
        : 'A definir';
      const cycle = cls?.cycle || 'Creche & Educação Infantil';

      const emailToUserId = new Map<string, string>();
      const nameToGuardianUserId = new Map<string, string>();
      const userPhoneById = new Map<string, string>();
      for (const u of usersRes.data ?? []) {
        if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
          userPhoneById.set(String(u.id), u.phone.trim());
        }
        if (typeof u.email === 'string' && u.id) {
          emailToUserId.set(u.email.trim().toLowerCase(), String(u.id));
        }
        if (u.role === 'pais' && typeof u.name === 'string' && u.name.trim() && u.id) {
          nameToGuardianUserId.set(normalizeExcelLookupKey(u.name), String(u.id));
        }
      }

      const existingStudentKeys = new Set<string>();
      let nextStudentNumber = 0;
      for (const st of existingStudentsRes.data ?? []) {
        const num = Number(st.student_number) || 0;
        if (num > nextStudentNumber) nextStudentNumber = num;
        existingStudentKeys.add(
          `${normalizeExcelLookupKey(String(st.name || ''))}|${normalizeExcelLookupKey(String(st.classroom_name || ''))}`
        );
      }

      const toInsert: Array<Record<string, unknown>> = [];
      const rowRelationships: Array<string | null> = [];
      const rowPhones: Array<string | null> = [];
      let skippedCount = 0;

      for (const item of rawStudents) {
        if (!item || typeof item !== 'object') continue;
        const st = item as {
          name?: unknown;
          age?: unknown;
          responsibleName?: unknown;
          guardianRelationship?: unknown;
          guardianEmail?: unknown;
          guardianPhone?: unknown;
          allergies?: unknown;
          medications?: unknown;
        };

        const stName = typeof st.name === 'string' ? st.name.trim().slice(0, 140) : '';
        if (!stName) {
          skippedCount += 1;
          continue;
        }

        const dedupKey = `${normalizeExcelLookupKey(stName)}|${normalizeExcelLookupKey(resolvedClassName)}`;
        if (existingStudentKeys.has(dedupKey)) {
          skippedCount += 1;
          continue;
        }
        existingStudentKeys.add(dedupKey);
        nextStudentNumber += 1;

        const stAge =
          typeof st.age === 'string' && st.age.trim() ? st.age.trim().slice(0, 60) : 'Não informada';
        const gEmail = typeof st.guardianEmail === 'string' ? st.guardianEmail.trim().toLowerCase() : '';
        const derivedResp = gEmail ? deriveNameFromEmailAddress(gEmail) : '';
        const respName = (
          typeof st.responsibleName === 'string' && st.responsibleName.trim()
            ? st.responsibleName.trim()
            : derivedResp || 'A definir'
        ).slice(0, 140);
        const rel = normalizeRelationshipInput(st.guardianRelationship);

        const respKey =
          normalizeExcelLookupKey(respName) !== 'a definir' ? normalizeExcelLookupKey(respName) : '';
        const guardianUserId = gEmail
          ? emailToUserId.get(gEmail) ?? null
          : respKey
          ? nameToGuardianUserId.get(respKey) ?? null
          : null;
        const stPhone =
          normalizePhoneInput(st.guardianPhone) ??
          (guardianUserId ? userPhoneById.get(guardianUserId) ?? null : null);

        rowRelationships.push(rel);
        rowPhones.push(stPhone);
        toInsert.push({
          student_number: nextStudentNumber,
          name: stName,
          classroom_id: cls?.id || null,
          classroom_name: resolvedClassName,
          cycle,
          age: stAge,
          avatar_letter: stName.charAt(0).toUpperCase() || 'C',
          status: 'Presente',
          guardian_user_id: guardianUserId,
          responsible_name: respName,
          guardian_relationship: rel,
          guardian_phone: stPhone,
          teacher_name: teacherName,
          allergies: Array.isArray(st.allergies) ? st.allergies.map(String).filter(Boolean).slice(0, 15) : [],
          medications: Array.isArray(st.medications) ? st.medications.map(String).filter(Boolean).slice(0, 15) : []
        });
      }

      if (toInsert.length === 0) {
        res.status(400).json({
          error: 'Nenhuma criança nova válida para matricular (nomes em falta ou já matriculadas nesta turma).'
        });
        return;
      }

      let { data: insertedStudents, error: insertError } = await supabase
        .from('students')
        .insert(toInsert)
        .select('*');

      if (insertError && isMissingOptionalStudentColumnError(insertError)) {
        const sanitized = toInsert.map(
          ({ guardian_relationship: _omittedRel, guardian_phone: _omittedPhone, ...rest }) => rest
        );
        const retry = await supabase.from('students').insert(sanitized).select('*');
        insertedStudents = retry.data;
        insertError = retry.error;
      }

      if (insertError) throw insertError;

      const relEntries: Record<string, string | null> = {};
      const phoneEntries: Record<string, string | null> = {};
      const enrichedInserted = (insertedStudents ?? []).map((row, idx) => {
        const rel = rowRelationships[idx] ?? null;
        const phone = rowPhones[idx] ?? null;
        if (row.id && rel) {
          relEntries[String(row.id)] = rel;
        }
        if (row.id && phone) {
          phoneEntries[String(row.id)] = phone;
        }
        return {
          ...row,
          guardian_relationship: rel,
          guardian_phone: phone
        };
      });

      if (Object.keys(relEntries).length > 0) {
        await saveRelationshipEntries(supabase, { students: relEntries });
      }
      if (Object.keys(phoneEntries).length > 0) {
        await saveStudentPhoneEntries(supabase, phoneEntries);
      }

      const createdCount = enrichedInserted.length;
      if (cls?.id && createdCount > 0) {
        await supabase
          .from('classrooms')
          .update({ enrolled: (cls.enrolled ?? 0) + createdCount })
          .eq('id', cls.id);
      }

      res.status(201).json({
        createdCount,
        skippedCount,
        classroomName: resolvedClassName,
        students: enrichedInserted
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao matricular crianças em massa na turma.');
    }
  });

  router.get('/admin/bulk-import/template', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (_req: AuthRequest, res) => {
    try {
      let classroomNames: string[] = [];
      if (isSupabaseConfigured()) {
        const supabase = getSupabaseClient();
        const { data } = await supabase.from('classrooms').select('name').order('name', { ascending: true }).limit(5);
        classroomNames = (data ?? []).map((c: { name: string }) => c.name).filter(Boolean);
      }
      const buffer = await generateStudentsGuardiansTemplateBuffer(classroomNames);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="modelo-cadastro-alunos-encarregados-mayelin.xlsx"'
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (error) {
      console.error('Failed to generate Excel template:', error);
      res.status(500).json({ error: 'Erro ao gerar modelo Excel.' });
    }
  });

  router.post('/admin/bulk-import/parse', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { filename, contentBase64 } = req.body ?? {};
    if (typeof filename !== 'string' || !filename.trim() || typeof contentBase64 !== 'string' || !contentBase64.trim()) {
      res.status(400).json({ error: 'Selecione um ficheiro Excel (.xlsx) ou CSV válido.' });
      return;
    }

    try {
      const parsed = await parseExcelOrCsvUpload(filename, contentBase64);
      const supabase = getSupabaseClient();

      const [classroomsRes, usersRes, studentsRes] = await Promise.all([
        supabase.from('classrooms').select('id, name, cycle, lead_teacher, enrolled'),
        supabase.from('portal_users').select('id, email, name, role'),
        supabase.from('students').select('id, name, classroom_name')
      ]);

      if (classroomsRes.error) throw classroomsRes.error;
      if (usersRes.error) throw usersRes.error;
      if (studentsRes.error) throw studentsRes.error;

      const classroomByKey = new Map<string, { id: string; name: string; cycle: string; lead_teacher: string }>();
      for (const cls of classroomsRes.data ?? []) {
        classroomByKey.set(normalizeExcelLookupKey(String(cls.name || '')), cls);
      }

      const existingUsersByEmail = new Map<string, { id: string; email: string; name: string; role: string }>();
      const existingGuardiansByName = new Map<string, { id: string; email: string; name: string; role: string }>();
      for (const u of usersRes.data ?? []) {
        if (typeof u.email === 'string') {
          existingUsersByEmail.set(u.email.trim().toLowerCase(), u);
        }
        if (u.role === 'pais' && typeof u.name === 'string' && u.name.trim()) {
          existingGuardiansByName.set(normalizeExcelLookupKey(u.name), u);
        }
      }

      const existingStudentKeys = new Set<string>();
      for (const st of studentsRes.data ?? []) {
        existingStudentKeys.add(
          `${normalizeExcelLookupKey(String(st.name || ''))}|${normalizeExcelLookupKey(String(st.classroom_name || ''))}`
        );
      }

      const seenUploadStudentKeys = new Set<string>();
      const missingClassroomsSet = new Set<string>();

      const guardians = parsed.guardians.map((g) => {
        const existingByEmail = g.email ? existingUsersByEmail.get(g.email.toLowerCase()) : undefined;
        const existingByName =
          !existingByEmail && !g.email && g.name
            ? existingGuardiansByName.get(normalizeExcelLookupKey(g.name))
            : undefined;
        const existingUser = existingByEmail ?? existingByName;
        return {
          ...g,
          alreadyExists: Boolean(existingUser),
          existingUserId: existingUser?.id ?? null,
          existingRole: existingUser?.role ?? null
        };
      });

      const guardiansWillCreateEmails = new Set(
        guardians.filter((g) => g.valid && !g.alreadyExists && g.email).map((g) => g.email.toLowerCase())
      );
      const guardiansWillCreateNoEmailNames = new Set(
        guardians
          .filter((g) => g.valid && !g.alreadyExists && !g.email && g.name)
          .map((g) => normalizeExcelLookupKey(g.name))
      );

      const students = parsed.students.map((st) => {
        const isPlaceholderClass =
          !st.classroomName || normalizeExcelLookupKey(st.classroomName) === 'a definir';
        const matchedCls = !isPlaceholderClass
          ? classroomByKey.get(normalizeExcelLookupKey(st.classroomName))
          : undefined;
        const resolvedClassName = matchedCls?.name || st.classroomName || 'A definir';
        if (!isPlaceholderClass && !matchedCls) {
          missingClassroomsSet.add(st.classroomName);
        }

        const dedupKey = `${normalizeExcelLookupKey(st.name)}|${normalizeExcelLookupKey(resolvedClassName)}`;
        const alreadyInDb = existingStudentKeys.has(dedupKey);
        const duplicateInFile = seenUploadStudentKeys.has(dedupKey);
        if (st.name && resolvedClassName) {
          seenUploadStudentKeys.add(dedupKey);
        }

        const alreadyExists = alreadyInDb || duplicateInFile;
        const emailLower = st.guardianEmail.toLowerCase();
        const respNameKey =
          st.responsibleName && normalizeExcelLookupKey(st.responsibleName) !== 'a definir'
            ? normalizeExcelLookupKey(st.responsibleName)
            : '';
        let guardianAccountStatus: 'existing' | 'will_create' | 'incomplete_no_email' | 'no_email' = 'no_email';
        if (emailLower) {
          if (existingUsersByEmail.has(emailLower)) {
            guardianAccountStatus = 'existing';
          } else if (guardiansWillCreateEmails.has(emailLower)) {
            guardianAccountStatus = 'will_create';
          }
        } else if (respNameKey) {
          if (existingGuardiansByName.has(respNameKey)) {
            guardianAccountStatus = 'existing';
          } else if (guardiansWillCreateNoEmailNames.has(respNameKey)) {
            guardianAccountStatus = 'incomplete_no_email';
          }
        }

        return {
          ...st,
          matchedClassroomId: matchedCls?.id ?? null,
          matchedClassroomName: matchedCls?.name ?? null,
          classroomExists: Boolean(matchedCls),
          alreadyExists,
          duplicateReason: alreadyInDb
            ? 'Já matriculado nesta turma'
            : duplicateInFile
            ? 'Duplicado no ficheiro'
            : null,
          guardianAccountStatus
        };
      });

      const warnings = [...parsed.warnings];
      if (missingClassroomsSet.size > 0) {
        warnings.push(
          `Turmas não encontradas no sistema (${Array.from(missingClassroomsSet).join(', ')}). Pode associar a uma turma existente na tabela abaixo antes de importar.`
        );
      }

      res.json({
        fileType: parsed.fileType,
        sheetsFound: parsed.sheetsFound,
        guardians,
        students,
        warnings
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao processar ficheiro Excel.';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/admin/bulk-import/commit', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const {
      guardians: rawGuardians = [],
      students: rawStudents = [],
      createGuardianAccounts = true
    } = req.body ?? {};

    if (!Array.isArray(rawGuardians) || !Array.isArray(rawStudents)) {
      res.status(400).json({ error: 'Dados de importação inválidos.' });
      return;
    }

    if (rawGuardians.length > MAX_EXCEL_ROWS || rawStudents.length > MAX_EXCEL_ROWS) {
      res.status(400).json({ error: `Máximo de ${MAX_EXCEL_ROWS} registos por importação.` });
      return;
    }

    if (rawGuardians.length === 0 && rawStudents.length === 0) {
      res.status(400).json({ error: 'Selecione pelo menos um aluno ou encarregado para importar.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const [classroomsRes, existingUsersRes, existingStudentsRes] = await Promise.all([
        supabase.from('classrooms').select('id, name, cycle, lead_teacher, enrolled'),
        supabase.from('portal_users').select('id, email, name, role, phone'),
        supabase.from('students').select('id, name, classroom_name, student_number')
      ]);

      if (classroomsRes.error) throw classroomsRes.error;
      if (existingUsersRes.error) throw existingUsersRes.error;
      if (existingStudentsRes.error) throw existingStudentsRes.error;

      const emailToUserId = new Map<string, string>();
      const nameToGuardianUserId = new Map<string, string>();
      const userPhoneById = new Map<string, string>();
      for (const u of existingUsersRes.data ?? []) {
        if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
          userPhoneById.set(String(u.id), u.phone.trim());
        }
        if (typeof u.email === 'string' && u.id) {
          emailToUserId.set(u.email.trim().toLowerCase(), String(u.id));
        }
        if (u.role === 'pais' && typeof u.name === 'string' && u.name.trim() && u.id) {
          nameToGuardianUserId.set(normalizeExcelLookupKey(u.name), String(u.id));
        }
      }

      let createdGuardians: Array<Record<string, unknown>> = [];
      const userRelUpdates: Record<string, string | null> = {};
      let skippedGuardiansCount = 0;
      let provisionalPasswordUsed: string | null = null;

      if (createGuardianAccounts && rawGuardians.length > 0) {
        const defaultInfo = await ensureDefaultPortalPassword(supabase);
        const provisionalHash = hashProvisionalPassword(defaultInfo.password);
        const toInsertGuardians: Array<Record<string, unknown>> = [];
        const guardianRels: Array<string | null> = [];
        const batchEmails = new Set<string>();
        const batchNoEmailKeys = new Set<string>();

        for (const item of rawGuardians) {
          if (!item || typeof item !== 'object') continue;
          const g = item as {
            name?: unknown;
            email?: unknown;
            phone?: unknown;
            nif?: unknown;
            guardianRelationship?: unknown;
          };
          const rawName = typeof g.name === 'string' ? g.name.trim().slice(0, 140) : '';
          const rawEmail = typeof g.email === 'string' ? g.email.trim().toLowerCase().slice(0, 140) : '';
          const hasValidEmail = Boolean(rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail));
          const gPhone = typeof g.phone === 'string' && g.phone.trim() ? g.phone.trim().slice(0, 40) : null;
          const gNif = typeof g.nif === 'string' && g.nif.trim() ? g.nif.trim().slice(0, 40) : null;
          const gRel = normalizeRelationshipInput(g.guardianRelationship);

          const gName =
            rawName ||
            (hasValidEmail
              ? deriveNameFromEmailAddress(rawEmail)
              : gPhone
              ? `Encarregado (${gPhone})`
              : gNif
              ? `Encarregado (NIF ${gNif})`
              : '');

          if (!gName) {
            skippedGuardiansCount += 1;
            continue;
          }

          if (hasValidEmail) {
            if (emailToUserId.has(rawEmail) || batchEmails.has(rawEmail)) {
              skippedGuardiansCount += 1;
              continue;
            }
            batchEmails.add(rawEmail);
          } else {
            const nameKey = normalizeExcelLookupKey(gName);
            const dedupNoEmail = `${nameKey}|${gPhone || gNif || ''}`;
            if (nameToGuardianUserId.has(nameKey) || batchNoEmailKeys.has(dedupNoEmail)) {
              skippedGuardiansCount += 1;
              continue;
            }
            batchNoEmailKeys.add(dedupNoEmail);
          }

          const finalEmail = hasValidEmail ? rawEmail : buildPendingEmail(gName);
          guardianRels.push(gRel);
          toInsertGuardians.push({
            name: gName,
            email: finalEmail,
            password_hash: provisionalHash,
            role: 'pais',
            title: gRel ? `Encarregado (${gRel})` : 'Encarregado de Educação',
            guardian_relationship: gRel,
            avatar_letter: gName.charAt(0).toUpperCase() || 'E',
            nif: gNif,
            phone: gPhone,
            access_level: 'Encarregado',
            department: 'Famílias & Encarregados',
            two_factor_enabled: true,
            status: 'Ativo',
            last_access: hasValidEmail
              ? 'Aguarda 1.º acesso (Palavra-passe padrão)'
              : 'Cadastro incompleto (falta e-mail)'
          });
        }

        if (toInsertGuardians.length > 0) {
          provisionalPasswordUsed = defaultInfo.password;
          const userSelectCols =
            'id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at';
          for (let i = 0; i < toInsertGuardians.length; i += 200) {
            const chunk = toInsertGuardians.slice(i, i + 200);
            let { data: insertedUsers, error: insertUsersError } = await supabase
              .from('portal_users')
              .insert(chunk)
              .select(userSelectCols);

            if (insertUsersError && isMissingOptionalStudentColumnError(insertUsersError)) {
              const sanitized = chunk.map(({ guardian_relationship: _omitted, ...rest }) => rest);
              const retry = await supabase
                .from('portal_users')
                .insert(sanitized)
                .select(userSelectCols);
              insertedUsers = retry.data;
              insertUsersError = retry.error;
            }

            if (insertUsersError) throw insertUsersError;
            (insertedUsers ?? []).forEach((u, idx) => {
              const rel = guardianRels[i + idx] ?? null;
              if (u.id && rel) {
                userRelUpdates[String(u.id)] = rel;
              }
              if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
                userPhoneById.set(String(u.id), u.phone.trim());
              }
              createdGuardians.push({
                ...u,
                guardian_relationship: rel
              });
              if (typeof u.email === 'string' && u.id) {
                emailToUserId.set(u.email.trim().toLowerCase(), String(u.id));
              }
              if (typeof u.name === 'string' && u.name.trim() && u.id) {
                nameToGuardianUserId.set(normalizeExcelLookupKey(u.name), String(u.id));
              }
            });
          }
        }
      }

      const classroomById = new Map<string, { id: string; name: string; cycle: string; lead_teacher: string; enrolled: number }>();
      const classroomByKey = new Map<string, { id: string; name: string; cycle: string; lead_teacher: string; enrolled: number }>();
      for (const cls of classroomsRes.data ?? []) {
        classroomById.set(String(cls.id), cls);
        classroomByKey.set(normalizeExcelLookupKey(String(cls.name || '')), cls);
      }

      const existingStudentKeys = new Set<string>();
      let nextStudentNumber = 0;
      for (const st of existingStudentsRes.data ?? []) {
        const num = Number(st.student_number) || 0;
        if (num > nextStudentNumber) nextStudentNumber = num;
        existingStudentKeys.add(
          `${normalizeExcelLookupKey(String(st.name || ''))}|${normalizeExcelLookupKey(String(st.classroom_name || ''))}`
        );
      }

      const toInsertStudents: Array<Record<string, unknown>> = [];
      const studentRels: Array<string | null> = [];
      const studentPhones: Array<string | null> = [];
      const classroomAddedCount = new Map<string, number>();
      let skippedStudentsCount = 0;

      for (const item of rawStudents) {
        if (!item || typeof item !== 'object') continue;
        const st = item as {
          name?: unknown;
          age?: unknown;
          classroomId?: unknown;
          classroomName?: unknown;
          responsibleName?: unknown;
          guardianRelationship?: unknown;
          guardianEmail?: unknown;
          guardianPhone?: unknown;
          allergies?: unknown;
          medications?: unknown;
        };

        const stName = typeof st.name === 'string' ? st.name.trim().slice(0, 140) : '';
        if (!stName) {
          skippedStudentsCount += 1;
          continue;
        }

        const stAge =
          typeof st.age === 'string' && st.age.trim() ? st.age.trim().slice(0, 60) : 'Não informada';
        const rawClassId = typeof st.classroomId === 'string' && st.classroomId.trim() ? st.classroomId.trim() : '';
        const rawClassName = typeof st.classroomName === 'string' ? st.classroomName.trim().slice(0, 100) : '';
        const isPlaceholderClass =
          !rawClassName || normalizeExcelLookupKey(rawClassName) === 'a definir';

        const gEmail = typeof st.guardianEmail === 'string' ? st.guardianEmail.trim().toLowerCase() : '';
        const derivedResp =
          gEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gEmail)
            ? deriveNameFromEmailAddress(gEmail)
            : '';
        const respName = (
          typeof st.responsibleName === 'string' && st.responsibleName.trim()
            ? st.responsibleName.trim()
            : derivedResp || 'A definir'
        ).slice(0, 140);
        const stRel = normalizeRelationshipInput(st.guardianRelationship);

        const matchedCls =
          (rawClassId ? classroomById.get(rawClassId) : undefined) ??
          (!isPlaceholderClass ? classroomByKey.get(normalizeExcelLookupKey(rawClassName)) : undefined);
        const resolvedClassName = matchedCls?.name || (isPlaceholderClass ? 'A definir' : rawClassName);

        const dedupKey = `${normalizeExcelLookupKey(stName)}|${normalizeExcelLookupKey(resolvedClassName)}`;
        if (existingStudentKeys.has(dedupKey)) {
          skippedStudentsCount += 1;
          continue;
        }
        existingStudentKeys.add(dedupKey);
        nextStudentNumber += 1;

        const respKey =
          normalizeExcelLookupKey(respName) !== 'a definir' ? normalizeExcelLookupKey(respName) : '';
        const guardianUserId = gEmail
          ? emailToUserId.get(gEmail) ?? null
          : respKey
          ? nameToGuardianUserId.get(respKey) ?? null
          : null;
        const stPhone =
          normalizePhoneInput(st.guardianPhone) ??
          (guardianUserId ? userPhoneById.get(guardianUserId) ?? null : null);
        const teacherName = matchedCls?.lead_teacher
          ? formatEducatorNameServer(matchedCls.lead_teacher)
          : resolvedClassName === 'A definir'
          ? 'A definir'
          : 'Tia Clara Marques';

        studentRels.push(stRel);
        studentPhones.push(stPhone);
        toInsertStudents.push({
          student_number: nextStudentNumber,
          name: stName,
          classroom_id: matchedCls?.id || null,
          classroom_name: resolvedClassName,
          cycle: matchedCls?.cycle || 'Creche & Educação Infantil',
          age: stAge,
          avatar_letter: stName.charAt(0).toUpperCase() || 'C',
          status: 'Presente',
          guardian_user_id: guardianUserId,
          responsible_name: respName,
          guardian_relationship: stRel,
          guardian_phone: stPhone,
          teacher_name: teacherName,
          allergies: Array.isArray(st.allergies) ? st.allergies.map(String).filter(Boolean).slice(0, 15) : [],
          medications: Array.isArray(st.medications) ? st.medications.map(String).filter(Boolean).slice(0, 15) : []
        });

        if (matchedCls?.id) {
          classroomAddedCount.set(matchedCls.id, (classroomAddedCount.get(matchedCls.id) ?? 0) + 1);
        }
      }

      const createdStudents: Array<Record<string, unknown>> = [];
      const studentRelUpdates: Record<string, string | null> = {};
      const studentPhoneUpdates: Record<string, string | null> = {};
      if (toInsertStudents.length > 0) {
        for (let i = 0; i < toInsertStudents.length; i += 200) {
          const chunk = toInsertStudents.slice(i, i + 200);
          let { data: insertedStudents, error: insertStudentsError } = await supabase
            .from('students')
            .insert(chunk)
            .select('*');

          if (insertStudentsError && isMissingOptionalStudentColumnError(insertStudentsError)) {
            const sanitized = chunk.map(
              ({ guardian_relationship: _omittedRel, guardian_phone: _omittedPhone, ...rest }) => rest
            );
            const retry = await supabase.from('students').insert(sanitized).select('*');
            insertedStudents = retry.data;
            insertStudentsError = retry.error;
          }

          if (insertStudentsError) throw insertStudentsError;
          (insertedStudents ?? []).forEach((stRow, idx) => {
            const rel = studentRels[i + idx] ?? null;
            const phone = studentPhones[i + idx] ?? null;
            if (stRow.id && rel) {
              studentRelUpdates[String(stRow.id)] = rel;
            }
            if (stRow.id && phone) {
              studentPhoneUpdates[String(stRow.id)] = phone;
            }
            createdStudents.push({
              ...stRow,
              guardian_relationship: rel,
              guardian_phone: phone
            });
          });
        }

        for (const [clsId, delta] of classroomAddedCount.entries()) {
          const cls = classroomById.get(clsId);
          if (cls) {
            await supabase
              .from('classrooms')
              .update({ enrolled: (cls.enrolled ?? 0) + delta })
              .eq('id', clsId);
          }
        }
      }

      if (Object.keys(userRelUpdates).length > 0 || Object.keys(studentRelUpdates).length > 0) {
        await saveRelationshipEntries(supabase, {
          users: userRelUpdates,
          students: studentRelUpdates
        });
      }
      if (Object.keys(studentPhoneUpdates).length > 0) {
        await saveStudentPhoneEntries(supabase, studentPhoneUpdates);
      }

      res.status(201).json({
        createdGuardiansCount: createdGuardians.length,
        skippedGuardiansCount,
        createdStudentsCount: createdStudents.length,
        skippedStudentsCount,
        provisionalPasswordUsed,
        guardians: createdGuardians,
        students: createdStudents
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao concluir importação em massa.');
    }
  });

  const formatDatePtDisplay = (raw?: string | null): string => {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) return new Date().toLocaleDateString('pt-PT');
    const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
    }
    return trimmed;
  };

  const syncStudentFinancialStatus = async (
    supabase: ReturnType<typeof getSupabaseClient>,
    studentId?: string | null
  ) => {
    if (!studentId) return;
    const { data: openInvoices } = await supabase
      .from('financial_records')
      .select('id')
      .eq('student_id', studentId)
      .neq('status', 'Liquidado')
      .limit(1);

    const nextStatus = openInvoices && openInvoices.length > 0 ? 'Pendente' : 'Regularizada';
    await supabase.from('students').update({ financial_status: nextStatus }).eq('id', studentId);
  };

  const getNextInvoiceSequenceStart = async (
    supabase: ReturnType<typeof getSupabaseClient>,
    prefix: 'FT' | 'FR' | 'PP' | 'FE',
    year: number
  ): Promise<number> => {
    const pattern = `${prefix}-${year}/%`;
    const { data: existing } = await supabase
      .from('financial_records')
      .select('invoice_number')
      .ilike('invoice_number', pattern);

    let maxSeq = 0;
    for (const row of existing ?? []) {
      const inv = String((row as { invoice_number?: string }).invoice_number || '');
      const match = inv.match(/\/(\d+)$/);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }
    return maxSeq + 1;
  };

  router.post('/admin/financial', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const {
      studentId,
      studentName,
      guardianName,
      nif,
      classGroup,
      description,
      amount,
      paymentMethod,
      dueDate,
      status,
      docPrefix,
      electronicMode,
      taxRate,
      taxExemptionCode,
      currency,
      exchangeRate,
      clientAddress,
      clientCity,
      clientEmail,
      itemCode,
      quantity,
      unitPrice,
      retentionRate,
      factplusDocType,
      observation
    } = req.body ?? {};

    const safeQty =
      quantity !== undefined && Number.isFinite(Number(quantity)) && Number(quantity) > 0
        ? Number(quantity)
        : 1;
    const safeTaxRate =
      taxRate !== undefined && [0, 5, 7, 14].includes(Number(taxRate))
        ? Number(taxRate)
        : 0;
    const safeRetentionRate =
      retentionRate !== undefined && [0, 6.5].includes(Number(retentionRate))
        ? Number(retentionRate)
        : 0;
    const safeCurrency: 'AOA' | 'USD' | 'EUR' =
      currency === 'USD' || currency === 'EUR' ? currency : 'AOA';
    const safeExchangeRate =
      safeCurrency === 'AOA' || !Number.isFinite(Number(exchangeRate)) || Number(exchangeRate) < 0
        ? 0
        : Number(exchangeRate);
    const safeExemptionCode =
      safeTaxRate === 0
        ? ['M10', 'M11', 'M02', 'M00'].includes(String(taxExemptionCode || '').toUpperCase())
          ? String(taxExemptionCode).toUpperCase()
          : 'M10'
        : null;

    const rawUnitPrice = Number(unitPrice);
    const rawAmount = Number(amount);
    const computedAmount =
      Number.isFinite(rawUnitPrice) && rawUnitPrice > 0
        ? Math.round(rawUnitPrice * safeQty * (1 + safeTaxRate / 100) * 100) / 100
        : rawAmount;
    const resolvedUnitPrice =
      Number.isFinite(rawUnitPrice) && rawUnitPrice > 0
        ? rawUnitPrice
        : Number.isFinite(computedAmount) && computedAmount > 0
        ? Number((computedAmount / (safeQty * (1 + safeTaxRate / 100))).toFixed(2))
        : 0;

    if (
      typeof studentName !== 'string' ||
      !studentName.trim() ||
      typeof guardianName !== 'string' ||
      !guardianName.trim() ||
      !Number.isFinite(computedAmount) ||
      computedAmount <= 0
    ) {
      res.status(400).json({ error: 'Dados da fatura inválidos.' });
      return;
    }

    const cleanNif = typeof nif === 'string' && nif.trim() ? nif.replace(/\s+/g, '') : '999999999';
    if (!/^(999999999|\d{9,10})$/.test(cleanNif)) {
      res.status(400).json({ error: 'NIF inválido. Utilize 9 ou 10 dígitos (ou 999999999 para consumidor final).' });
      return;
    }

    const cleanClientAddress =
      typeof clientAddress === 'string' && clientAddress.trim() ? clientAddress.trim() : 'Luanda, Angola';
    const cleanClientCity =
      typeof clientCity === 'string' && clientCity.trim() ? clientCity.trim() : 'Luanda';
    const cleanClientEmail =
      typeof clientEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail.trim())
        ? clientEmail.trim()
        : null;
    const cleanItemCode =
      typeof itemCode === 'string' && itemCode.trim() ? itemCode.trim().slice(0, 40) : 'PROP-EDU';
    const cleanObservation =
      typeof observation === 'string' && observation.trim() ? observation.trim().slice(0, 300) : null;

    const isElectronic = Boolean(electronicMode) || docPrefix === 'FE';
    const safePrefix: 'FT' | 'FR' | 'PP' | 'FE' = isElectronic
      ? 'FE'
      : docPrefix === 'FR' || docPrefix === 'PP'
      ? docPrefix
      : 'FT';
    const resolvedStatus = ['Liquidado', 'Pendente', 'Aviso Enviado'].includes(status)
      ? status
      : safePrefix === 'FR'
      ? 'Liquidado'
      : 'Pendente';
    const resolvedFpDocType: FactPlusDocType =
      factplusDocType === 'factura-recibo' || factplusDocType === 'proforma' || factplusDocType === 'factura'
        ? factplusDocType
        : resolvedStatus === 'Liquidado'
        ? 'factura-recibo'
        : safePrefix === 'PP'
        ? 'proforma'
        : 'factura';

    try {
      const supabase = getSupabaseClient();
      let guardianUserId: string | null = null;
      const cleanStudentId = typeof studentId === 'string' && studentId.trim() ? studentId.trim() : null;
      if (cleanStudentId) {
        const { data: st } = await supabase
          .from('students')
          .select('guardian_user_id')
          .eq('id', cleanStudentId)
          .maybeSingle();
        guardianUserId = st?.guardian_user_id ?? null;
      }

      const year = new Date().getFullYear();
      const nextSeq = await getNextInvoiceSequenceStart(supabase, safePrefix, year);
      const invoiceNumber = `${safePrefix}-${year}/${String(nextSeq).padStart(4, '0')}`;

      const { data, error } = await supabase
        .from('financial_records')
        .insert({
          student_id: cleanStudentId,
          guardian_user_id: guardianUserId,
          student_name: studentName.trim(),
          guardian_name: guardianName.trim(),
          nif: cleanNif,
          class_group: typeof classGroup === 'string' && classGroup.trim() ? classGroup.trim() : 'Creche Mayelin',
          description: typeof description === 'string' && description.trim() ? description.trim() : 'Mensalidade Escolar',
          amount: computedAmount,
          payment_method:
            typeof paymentMethod === 'string' && paymentMethod.trim()
              ? paymentMethod.trim()
              : 'Multicaixa Express (MCX)',
          status: resolvedStatus,
          invoice_number: invoiceNumber,
          due_date: formatDatePtDisplay(dueDate),
          paid_date: resolvedStatus === 'Liquidado' ? new Date().toLocaleDateString('pt-PT') : null
        })
        .select('*')
        .single();

      if (error) throw error;
      await syncStudentFinancialStatus(supabase, cleanStudentId);

      // Persist optional AGT fiscal compliance fields (graceful fallback if incremental SQL columns not yet migrated)
      const agtFieldsUpdate = {
        tax_rate: safeTaxRate,
        tax_exemption_code: safeExemptionCode,
        currency: safeCurrency,
        client_address: cleanClientAddress,
        client_city: cleanClientCity,
        item_code: cleanItemCode,
        quantity: safeQty,
        unit_price: resolvedUnitPrice,
        retention_rate: safeRetentionRate,
        factplus_doc_type: resolvedFpDocType,
        factplus_observation: cleanObservation
      };

      const { data: agtUpdated, error: agtErr } = await supabase
        .from('financial_records')
        .update(agtFieldsUpdate)
        .eq('id', data.id)
        .select('*')
        .maybeSingle();

      let finalRecord = !agtErr && agtUpdated ? agtUpdated : { ...data, ...agtFieldsUpdate };
      let factplusValidation: Record<string, unknown> | null = null;

      if (isElectronic && data) {
        const validationInput = {
          ...finalRecord,
          exchange_rate: safeExchangeRate,
          client_email: cleanClientEmail
        };
        const localValidation = runLocalFiscalValidation(validationInput);
        const configured = isFactPlusConfigured();

        let fpRef: string | null = null;
        let fpStatus = 'FE Emitida';
        let fpMessage =
          'Fatura Eletrónica (FE) emitida com pré-validação AGT local. A certificação online fica disponível após ativação no servidor.';
        let fpValid = false;
        let fpMode: 'create' | 'local-check' | 'local-only' = 'local-only';

        if (!localValidation.valid) {
          fpStatus = 'FE Requer Revisão';
          fpMessage = 'Corrija os campos assinalados antes de certificar na FactPlus.';
          fpMode = 'local-check';
        } else if (configured) {
          fpMode = 'create';
          try {
            const createRes = await createFactPlusDocument(validationInput, localValidation, resolvedFpDocType);
            fpValid = createRes.success;
            fpRef = createRes.reference;
            fpStatus = createRes.success ? 'Certificada FactPlus (FE)' : 'Rejeitada pela FactPlus (FE)';
            fpMessage = createRes.message;
          } catch (fpErr) {
            fpValid = false;
            fpStatus = 'FE Pendente Certificação';
            fpMessage =
              fpErr instanceof Error
                ? `Emitida localmente em série FE. A certificação automática FactPlus falhou: ${fpErr.message}`
                : 'Emitida localmente em série FE. Erro ao comunicar com o sistema FactPlus.';
          }
        } else {
          fpStatus = 'FE Local (Aguarda Ligação FactPlus)';
        }

        let schemaColumnWarning = Boolean(agtErr);
        const { data: updatedFpRecord, error: fpUpdateError } = await supabase
          .from('financial_records')
          .update({
            factplus_reference: fpRef,
            factplus_status: fpStatus,
            factplus_validated_at: new Date().toISOString(),
            factplus_message: fpMessage
          })
          .eq('id', data.id)
          .select('*')
          .maybeSingle();

        if (fpUpdateError) {
          const errCode = (fpUpdateError as { code?: string }).code;
          if (errCode === '42703' || errCode === 'PGRST204') {
            schemaColumnWarning = true;
          }
        } else if (updatedFpRecord) {
          finalRecord = updatedFpRecord;
        } else {
          finalRecord = {
            ...finalRecord,
            factplus_reference: fpRef,
            factplus_status: fpStatus,
            factplus_message: fpMessage
          };
        }

        factplusValidation = {
          valid: fpValid,
          configured,
          mode: fpMode,
          reference: fpRef,
          factplusStatus: fpStatus,
          message: fpMessage,
          checks: localValidation.checks,
          schemaColumnWarning,
          record: finalRecord
        };
      }

      await dispatchGuardianInvoiceNotification({
        supabase,
        record: finalRecord,
        eventType: 'invoice_created',
        title: `Nova fatura emitida (${finalRecord.invoice_number})`,
        body: `${finalRecord.student_name} · ${finalRecord.description} — Kz ${Number(finalRecord.amount || 0).toLocaleString('pt-PT')}${
          finalRecord.factplus_reference ? ` · Ref. FactPlus ${finalRecord.factplus_reference}` : ''
        }`
      });

      res.status(201).json({
        record: finalRecord,
        electronicMode: isElectronic,
        factplusValidation
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao emitir fatura.');
    }
  });

  router.post('/admin/financial/batch', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const {
      classroomName,
      studentIds,
      description,
      amount,
      paymentMethod,
      dueDate,
      docPrefix,
      electronicMode
    } = req.body ?? {};

    const numericAmount = Number(amount);
    if (
      typeof description !== 'string' ||
      description.trim().length < 3 ||
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0
    ) {
      res.status(400).json({ error: 'Indique uma descrição válida e montante superior a zero Kz.' });
      return;
    }

    const isElectronic = Boolean(electronicMode) || docPrefix === 'FE';
    const safePrefix: 'FT' | 'FR' | 'PP' | 'FE' = isElectronic
      ? 'FE'
      : docPrefix === 'FR' || docPrefix === 'PP'
      ? docPrefix
      : 'FT';

    try {
      const supabase = getSupabaseClient();
      let studentsQuery = supabase
        .from('students')
        .select('id, name, classroom_name, responsible_name, guardian_user_id')
        .order('student_number', { ascending: true });

      if (Array.isArray(studentIds) && studentIds.length > 0) {
        const cleanIds = studentIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
        if (cleanIds.length === 0) {
          res.status(400).json({ error: 'Nenhuma criança selecionada para faturação em lote.' });
          return;
        }
        studentsQuery = studentsQuery.in('id', cleanIds);
      } else if (typeof classroomName === 'string' && classroomName.trim() && classroomName !== 'todas') {
        studentsQuery = studentsQuery.eq('classroom_name', classroomName.trim());
      }

      const { data: targetStudents, error: stError } = await studentsQuery;
      if (stError) throw stError;

      if (!targetStudents || targetStudents.length === 0) {
        res.status(400).json({ error: 'Nenhuma criança matriculada encontrada para os critérios selecionados.' });
        return;
      }

      const cleanDescription = description.trim();
      const targetIds = targetStudents.map((s) => s.id);
      const { data: existingDuplicates } = await supabase
        .from('financial_records')
        .select('student_id, description')
        .in('student_id', targetIds)
        .ilike('description', cleanDescription);

      const alreadyBilledIds = new Set(
        (existingDuplicates ?? [])
          .map((r) => r.student_id)
          .filter((v): v is string => typeof v === 'string')
      );

      const guardianIds = Array.from(
        new Set(
          targetStudents
            .map((s) => s.guardian_user_id)
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      );
      const nifByUserId = new Map<string, string>();
      if (guardianIds.length > 0) {
        const { data: guardianProfiles } = await supabase
          .from('portal_users')
          .select('id, nif')
          .in('id', guardianIds);
        for (const gp of guardianProfiles ?? []) {
          if (gp.nif && /^(999999999|\d{9,10})$/.test(String(gp.nif).replace(/\s+/g, ''))) {
            nifByUserId.set(gp.id, String(gp.nif).replace(/\s+/g, ''));
          }
        }
      }

      const studentsToBill = targetStudents.filter((s) => !alreadyBilledIds.has(s.id));
      const skippedCount = targetStudents.length - studentsToBill.length;

      if (studentsToBill.length === 0) {
        res.json({
          createdCount: 0,
          skippedCount,
          records: []
        });
        return;
      }

      const year = new Date().getFullYear();
      let seq = await getNextInvoiceSequenceStart(supabase, safePrefix, year);
      const resolvedDueDate = formatDatePtDisplay(dueDate);
      const resolvedMethod =
        typeof paymentMethod === 'string' && paymentMethod.trim()
          ? paymentMethod.trim()
          : 'Multicaixa Express (MCX)';

      const rowsToInsert = studentsToBill.map((st) => {
        const invoiceNumber = `${safePrefix}-${year}/${String(seq).padStart(4, '0')}`;
        seq += 1;
        return {
          student_id: st.id,
          guardian_user_id: st.guardian_user_id || null,
          student_name: st.name,
          guardian_name: st.responsible_name || 'Encarregado de Educação',
          nif: (st.guardian_user_id && nifByUserId.get(st.guardian_user_id)) || '999999999',
          class_group: st.classroom_name || 'Creche Mayelin',
          description: cleanDescription,
          amount: numericAmount,
          payment_method: resolvedMethod,
          status: 'Pendente',
          invoice_number: invoiceNumber,
          due_date: resolvedDueDate
        };
      });

      const { data: insertedRecords, error: insertErr } = await supabase
        .from('financial_records')
        .insert(rowsToInsert)
        .select('*');

      if (insertErr) throw insertErr;

      let finalBatchRecords = insertedRecords ?? [];

      if (isElectronic && finalBatchRecords.length > 0) {
        const batchFpStatus = isFactPlusConfigured()
          ? 'FE Emitida (Pronta p/ Certificação)'
          : 'FE Local (Aguarda Ligação FactPlus)';
        const batchFpMessage = isFactPlusConfigured()
          ? 'Emitida em série FE. Clique em "FactPlus" para transmitir individualmente.'
          : 'Emitida em série FE com pré-validação AGT local.';
        const { data: updatedBatchRecords, error: batchFpErr } = await supabase
          .from('financial_records')
          .update({
            factplus_status: batchFpStatus,
            factplus_message: batchFpMessage
          })
          .in(
            'id',
            finalBatchRecords.map((r) => r.id)
          )
          .select('*');

        if (!batchFpErr && updatedBatchRecords && updatedBatchRecords.length > 0) {
          finalBatchRecords = updatedBatchRecords;
        }
      }

      await supabase
        .from('students')
        .update({ financial_status: 'Pendente' })
        .in(
          'id',
          studentsToBill.map((s) => s.id)
        );

      await Promise.allSettled(
        finalBatchRecords.map((rec) =>
          dispatchGuardianInvoiceNotification({
            supabase,
            record: rec,
            eventType: 'invoice_created',
            title: `Nova mensalidade emitida (${rec.invoice_number})`,
            body: `${rec.student_name} · ${rec.description} — Kz ${Number(rec.amount || 0).toLocaleString('pt-PT')} (Vencimento: ${rec.due_date})`
          })
        )
      );

      res.status(201).json({
        createdCount: finalBatchRecords.length || rowsToInsert.length,
        skippedCount,
        records: finalBatchRecords
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao emitir faturação em lote.');
    }
  });

  router.patch('/admin/financial/:id/status', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!['Liquidado', 'Pendente', 'Aviso Enviado'].includes(status)) {
      res.status(400).json({ error: 'Estado financeiro inválido.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('financial_records')
        .update({
          status,
          paid_date: status === 'Liquidado' ? new Date().toLocaleDateString('pt-PT') : null
        })
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      await syncStudentFinancialStatus(supabase, data?.student_id);

      // Best-effort sync with FactPlus if record has an active FactPlus reference
      if (status === 'Liquidado' && data?.factplus_reference && isFactPlusConfigured()) {
        try {
          await alterFactPlusDocument(String(data.factplus_reference), 'factura', 'settled');
        } catch {
          // Do not block local settlement status if FactPlus sync fails
        }
      }

      if (data) {
        await dispatchGuardianInvoiceNotification({
          supabase,
          record: data,
          eventType: 'invoice_status_changed',
          title: `Fatura ${data.invoice_number}: ${status}`,
          body: `${data.student_name} · Estado atualizado para "${status}" (${data.description} — Kz ${Number(data.amount || 0).toLocaleString('pt-PT')}).`
        });
      }

      res.json({ record: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar estado financeiro.');
    }
  });

  // ============================================================================
  // DESPESAS OPERACIONAIS, FOLHA SALARIAL & CONTAS A PAGAR
  // ============================================================================
  const VALID_EXPENSE_CATEGORIES = [
    'Folha Salarial & Tias',
    'Alimentação & Cantina',
    'Material Pedagógico',
    'Renda, Água & Energia',
    'Manutenção & Limpeza',
    'Impostos & Segurança Social',
    'Outros Custos'
  ] as const;

  router.post('/admin/expenses', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { category, description, supplierName, supplierNif, amount, paymentMethod, expenseDate, status, notes } =
      req.body ?? {};

    const numericAmount = Number(amount);
    if (
      typeof category !== 'string' ||
      !VALID_EXPENSE_CATEGORIES.includes(category as (typeof VALID_EXPENSE_CATEGORIES)[number]) ||
      typeof description !== 'string' ||
      description.trim().length < 2 ||
      typeof supplierName !== 'string' ||
      supplierName.trim().length < 2 ||
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0
    ) {
      res.status(400).json({
        error: 'Categoria, descrição, fornecedor/colaborador e montante válido superior a zero Kz são obrigatórios.'
      });
      return;
    }

    const cleanNif = typeof supplierNif === 'string' && supplierNif.trim() ? supplierNif.replace(/\s+/g, '') : null;
    if (cleanNif && !/^(999999999|\d{9,10})$/.test(cleanNif)) {
      res.status(400).json({ error: 'NIF do fornecedor inválido (use 9 ou 10 dígitos).' });
      return;
    }

    const resolvedStatus = ['Pago', 'Agendado', 'Pendente'].includes(status) ? status : 'Pago';

    try {
      const supabase = getSupabaseClient();
      const year = new Date().getFullYear();
      const { data: existingRefs, error: refErr } = await supabase
        .from('financial_expenses')
        .select('reference_code')
        .ilike('reference_code', `DESP-${year}/%`);

      if (refErr) {
        const code = (refErr as { code?: string }).code;
        if (code === '42P01' || code === 'PGRST205') {
          res.status(400).json({
            error: 'Tabela de despesas ainda não criada no Supabase. Execute a atualização SQL de schema.sql.'
          });
          return;
        }
        throw refErr;
      }

      let maxSeq = 0;
      for (const row of existingRefs ?? []) {
        const match = String((row as { reference_code?: string }).reference_code || '').match(/\/(\d+)$/);
        if (match) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isFinite(parsed) && parsed > maxSeq) maxSeq = parsed;
        }
      }

      const referenceCode = `DESP-${year}/${String(maxSeq + 1).padStart(4, '0')}`;
      const { data, error } = await supabase
        .from('financial_expenses')
        .insert({
          category,
          description: description.trim(),
          supplier_name: supplierName.trim(),
          supplier_nif: cleanNif,
          reference_code: referenceCode,
          amount: numericAmount,
          payment_method:
            typeof paymentMethod === 'string' && paymentMethod.trim()
              ? paymentMethod.trim()
              : 'Transferência Bancária (AO06)',
          expense_date: formatDatePtDisplay(expenseDate),
          status: resolvedStatus,
          recorded_by: req.user?.name || 'Administração',
          notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ expense: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar despesa.');
    }
  });

  router.patch('/admin/expenses/:id/status', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!['Pago', 'Agendado', 'Pendente'].includes(status)) {
      res.status(400).json({ error: 'Estado da despesa inválido.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('financial_expenses')
        .update({ status })
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      res.json({ expense: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar estado da despesa.');
    }
  });

  router.delete('/admin/expenses/:id', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase.from('financial_expenses').delete().eq('id', id);
      if (error) throw error;
      res.json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao remover despesa.');
    }
  });

  // ============================================================================
  // FACTPLUS API INTEGRATION (SERVER-SIDE ONLY)
  // ============================================================================
  router.get('/admin/factplus/status', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), (_req, res) => {
    res.json({
      configured: isFactPlusConfigured()
    });
  });

  router.post('/admin/financial/:id/validate-factplus', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const body = (req.body ?? {}) as { reference?: string; docType?: string };
    const explicitDocType: FactPlusDocType | null =
      body.docType === 'factura-recibo' || body.docType === 'proforma' || body.docType === 'factura'
        ? body.docType
        : null;

    try {
      const supabase = getSupabaseClient();
      const { data: record, error: fetchError } = await supabase
        .from('financial_records')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!record) {
        res.status(404).json({ error: 'Fatura não encontrada.' });
        return;
      }

      const invUpper = String(record.invoice_number || '').toUpperCase();
      const storedFpDocType =
        record.factplus_doc_type === 'factura-recibo' ||
        record.factplus_doc_type === 'proforma' ||
        record.factplus_doc_type === 'factura'
          ? (record.factplus_doc_type as FactPlusDocType)
          : null;
      const docType: FactPlusDocType =
        explicitDocType ||
        storedFpDocType ||
        (invUpper.startsWith('FR')
          ? 'factura-recibo'
          : invUpper.startsWith('PP')
          ? 'proforma'
          : invUpper.startsWith('FE') && record.status === 'Liquidado'
          ? 'factura-recibo'
          : 'factura');

      const localValidation = runLocalFiscalValidation(record);
      const configured = isFactPlusConfigured();

      if (!localValidation.valid) {
        res.json({
          valid: false,
          configured,
          mode: 'local-check',
          reference: record.factplus_reference ?? null,
          factplusStatus: 'Dados Fiscais Inválidos',
          message: 'Corrija os campos assinalados antes de validar na FactPlus.',
          checks: localValidation.checks,
          record
        });
        return;
      }

      if (!configured) {
        res.json({
          valid: false,
          configured: false,
          mode: 'local-only',
          reference: record.factplus_reference ?? null,
          factplusStatus: 'Ligação Online Pendente',
          message:
            'Pré-validação AGT concluída com sucesso. A certificação online automática aguarda ativação no servidor.',
          checks: localValidation.checks,
          record
        });
        return;
      }

      const providedRef = typeof body.reference === 'string' && body.reference.trim() ? body.reference.trim() : null;
      const existingRef =
        typeof record.factplus_reference === 'string' && record.factplus_reference.trim()
          ? record.factplus_reference.trim()
          : null;
      const targetRef = providedRef || existingRef;

      let valid = false;
      let mode: 'create' | 'view' = targetRef ? 'view' : 'create';
      let resultRef: string | null = targetRef;
      let statusLabel = 'Pendente';
      let message = '';

      if (targetRef) {
        const viewRes = await viewFactPlusDocument(targetRef, docType);
        valid = viewRes.success;
        resultRef = viewRes.reference;
        statusLabel = viewRes.success
          ? viewRes.statusText
            ? `Validada (${viewRes.statusText})`
            : 'Validada na FactPlus'
          : 'Não Validada na FactPlus';
        message = viewRes.message;
      } else {
        const createRes = await createFactPlusDocument(record, localValidation, docType);
        valid = createRes.success;
        resultRef = createRes.reference;
        statusLabel = createRes.success
          ? invUpper.startsWith('FE')
            ? 'Certificada FactPlus (FE)'
            : 'Certificada FactPlus'
          : 'Rejeitada pela FactPlus';
        message = createRes.message;
      }

      let updatedRecord = record;
      let schemaColumnWarning = false;

      const { data: savedRecord, error: updateError } = await supabase
        .from('financial_records')
        .update({
          factplus_reference: resultRef,
          factplus_status: statusLabel,
          factplus_validated_at: new Date().toISOString(),
          factplus_message: message
        })
        .eq('id', id)
        .select('*')
        .maybeSingle();

      if (updateError) {
        // Gracefully handle environments where optional FactPlus columns are not yet migrated
        const errCode = (updateError as { code?: string }).code;
        if (errCode === '42703' || errCode === 'PGRST204') {
          schemaColumnWarning = true;
        } else {
          throw updateError;
        }
      } else if (savedRecord) {
        updatedRecord = savedRecord;
      }

      if (valid) {
        await dispatchGuardianInvoiceNotification({
          supabase,
          record: updatedRecord,
          eventType: 'invoice_certified',
          title: `Fatura validada eletronicamente (${updatedRecord.invoice_number})`,
          body: `${updatedRecord.student_name} · ${statusLabel}${resultRef ? ` · Ref. ${resultRef}` : ''}`
        });
      }

      res.json({
        valid,
        configured: true,
        mode,
        reference: resultRef,
        factplusStatus: statusLabel,
        message,
        checks: localValidation.checks,
        schemaColumnWarning,
        record: updatedRecord
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Erro ao comunicar com a API FactPlus.';
      res.status(502).json({ error: errMsg });
    }
  });

  router.post('/admin/financial/:id/cancel-factplus', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { reason } = (req.body ?? {}) as { reason?: string };
    const cleanReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim().slice(0, 200)
        : 'Anulação solicitada pela administração escolar';

    try {
      const supabase = getSupabaseClient();
      const { data: record, error: fetchError } = await supabase
        .from('financial_records')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!record) {
        res.status(404).json({ error: 'Fatura não encontrada.' });
        return;
      }

      let message = `Documento marcado como anulado (${cleanReason}).`;
      if (record.factplus_reference && isFactPlusConfigured()) {
        const docType =
          record.factplus_doc_type === 'factura-recibo' || record.invoice_number?.startsWith('FR')
            ? 'factura-recibo'
            : 'factura';
        const alterRes = await alterFactPlusDocument(
          String(record.factplus_reference),
          docType,
          'canceled',
          cleanReason
        );
        if (!alterRes.success) {
          res.status(400).json({ error: alterRes.message || 'FactPlus recusou a anulação do documento.' });
          return;
        }
        message = alterRes.message;
      }

      const { data: updated, error: updateErr } = await supabase
        .from('financial_records')
        .update({
          factplus_status: 'Anulada (FactPlus)',
          factplus_validated_at: new Date().toISOString(),
          factplus_message: message
        })
        .eq('id', id)
        .select('*')
        .maybeSingle();

      if (updateErr) {
        const errCode = (updateErr as { code?: string }).code;
        if (errCode !== '42703' && errCode !== 'PGRST204') {
          throw updateErr;
        }
      }

      const canceledRecord = updated || {
        ...record,
        factplus_status: 'Anulada (FactPlus)',
        factplus_message: message
      };

      await dispatchGuardianInvoiceNotification({
        supabase,
        record: canceledRecord,
        eventType: 'invoice_canceled',
        title: `Fatura cancelada (${record.invoice_number})`,
        body: `${record.student_name} · ${message}`
      });

      res.json({
        ok: true,
        message,
        record: canceledRecord
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Erro ao anular documento na FactPlus.';
      res.status(502).json({ error: errMsg });
    }
  });

  router.post('/admin/factplus/verify-reference', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { reference, docType, financialRecordId } = (req.body ?? {}) as {
      reference?: string;
      docType?: string;
      financialRecordId?: string;
    };

    if (typeof reference !== 'string' || !reference.trim() || reference.trim().length > 80) {
      res.status(400).json({ error: 'Indique uma referência de factura FactPlus válida.' });
      return;
    }

    if (!isFactPlusConfigured()) {
      res.status(503).json({
        error: 'A consulta online de referências na FactPlus ainda não está ativa no servidor.'
      });
      return;
    }

    const parsedType: FactPlusDocType | undefined =
      docType === 'factura' ||
      docType === 'factura-recibo' ||
      docType === 'proforma' ||
      docType === 'nota-credito' ||
      docType === 'nota-debito'
        ? docType
        : undefined;

    try {
      const viewRes = await viewFactPlusDocument(reference.trim(), parsedType);
      let updatedRecord = null;

      if (typeof financialRecordId === 'string' && financialRecordId.trim()) {
        const supabase = getSupabaseClient();
        const { data: saved, error: updateError } = await supabase
          .from('financial_records')
          .update({
            factplus_reference: viewRes.reference,
            factplus_status: viewRes.success ? 'Validada na FactPlus' : 'Não Validada na FactPlus',
            factplus_validated_at: new Date().toISOString(),
            factplus_message: viewRes.message
          })
          .eq('id', financialRecordId.trim())
          .select('*')
          .maybeSingle();

        if (!updateError && saved) {
          updatedRecord = saved;
        }
      }

      res.json({
        valid: viewRes.success,
        reference: viewRes.reference,
        statusText: viewRes.statusText,
        message: viewRes.message,
        record: updatedRecord
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Erro ao consultar referência na FactPlus.';
      res.status(502).json({ error: errMsg });
    }
  });

  // Helper: annotate FactPlus import candidates with duplicate flags and student auto-matching
  async function enrichFactPlusImportCandidates(
    supabase: ReturnType<typeof getSupabaseClient>,
    docs: FactPlusParsedDocument[]
  ) {
    const [existingRes, studentsRes, usersRes] = await Promise.all([
      supabase.from('financial_records').select('invoice_number, factplus_reference'),
      supabase.from('students').select('id, name, classroom_name, responsible_name, guardian_user_id'),
      supabase.from('portal_users').select('id, nif, email')
    ]);

    const existingInvNums = new Set<string>();
    const existingFpRefs = new Set<string>();
    for (const r of existingRes.data ?? []) {
      if (r.invoice_number) existingInvNums.add(String(r.invoice_number).trim().toLowerCase());
      if (r.factplus_reference) existingFpRefs.add(String(r.factplus_reference).trim().toLowerCase());
    }

    const nifByGuardianId = new Map<string, string>();
    const emailByGuardianId = new Map<string, string>();
    for (const u of usersRes.data ?? []) {
      if (u.id && u.nif) nifByGuardianId.set(u.id, String(u.nif).replace(/\s+/g, ''));
      if (u.id && u.email) emailByGuardianId.set(u.id, String(u.email).trim().toLowerCase());
    }

    const students = studentsRes.data ?? [];
    const norm = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();

    return docs.map((doc) => {
      const invKey = doc.invoiceNumber.trim().toLowerCase();
      const refKey = (doc.factplusReference || '').trim().toLowerCase();
      const alreadyExists =
        existingInvNums.has(invKey) || (Boolean(refKey) && existingFpRefs.has(refKey));

      let matchedStudent = null as (typeof students)[number] | null;
      if (doc.nif && doc.nif !== '999999999') {
        matchedStudent =
          students.find(
            (st) => st.guardian_user_id && nifByGuardianId.get(st.guardian_user_id) === doc.nif
          ) || null;
      }
      if (!matchedStudent && doc.clientEmail) {
        const cleanEmail = doc.clientEmail.trim().toLowerCase();
        matchedStudent =
          students.find(
            (st) => st.guardian_user_id && emailByGuardianId.get(st.guardian_user_id) === cleanEmail
          ) || null;
      }
      if (!matchedStudent) {
        const gNorm = norm(doc.guardianName);
        const sNorm = norm(doc.studentName);
        matchedStudent =
          students.find((st) => {
            const stResp = norm(st.responsible_name || '');
            const stName = norm(st.name || '');
            return (
              (gNorm.length >= 4 && (stResp.includes(gNorm) || gNorm.includes(stResp))) ||
              (sNorm.length >= 4 && (stName.includes(sNorm) || sNorm.includes(stName)))
            );
          }) || null;
      }

      return {
        ...doc,
        alreadyExists,
        matchedStudentId: matchedStudent?.id ?? null,
        matchedStudentName: matchedStudent?.name ?? null,
        matchedClassGroup: matchedStudent?.classroom_name ?? null
      };
    });
  }

  router.post('/admin/factplus/fetch-documents', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { docTypes } = (req.body ?? {}) as { docTypes?: unknown };
    const allowedTypes: FactPlusDocType[] = ['factura', 'factura-recibo', 'proforma', 'nota-credito', 'nota-debito'];
    const requestedTypes: FactPlusDocType[] = Array.isArray(docTypes)
      ? docTypes.filter((t): t is FactPlusDocType => typeof t === 'string' && allowedTypes.includes(t as FactPlusDocType))
      : [];
    const targetTypes: FactPlusDocType[] =
      requestedTypes.length > 0 ? requestedTypes : ['factura', 'factura-recibo', 'proforma'];

    if (!isFactPlusConfigured()) {
      res.json({
        configured: false,
        documents: [],
        warnings: [
          'A sincronização online direta com a FactPlus ainda não está ativa no servidor. Pode importar faturas agora através de um ficheiro SAF-T (AO) XML ou CSV exportado da FactPlus.'
        ]
      });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const collected: FactPlusParsedDocument[] = [];
      const warnings: string[] = [];

      for (const dt of targetTypes) {
        try {
          const result = await listFactPlusDocuments(dt);
          if (result.documents.length > 0) {
            collected.push(...result.documents);
          } else if (!result.success && result.message) {
            warnings.push(`${dt}: ${result.message}`);
          }
        } catch (err) {
          warnings.push(
            `${dt}: ${err instanceof Error ? err.message : 'Não foi possível consultar este tipo de documento.'}`
          );
        }
      }

      const enriched = await enrichFactPlusImportCandidates(supabase, collected);
      res.json({
        configured: true,
        documents: enriched,
        warnings
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao consultar documentos na FactPlus.');
    }
  });

  router.post('/admin/factplus/parse-import-file', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { filename, content } = (req.body ?? {}) as { filename?: unknown; content?: unknown };
    if (typeof filename !== 'string' || !filename.trim() || typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ error: 'Selecione um ficheiro SAF-T (AO) XML ou CSV exportado da FactPlus.' });
      return;
    }
    if (content.length > 5_500_000) {
      res.status(400).json({ error: 'O ficheiro excede o limite máximo permitido de 5 MB.' });
      return;
    }

    try {
      const parsed = parseFactPlusImportFile(filename.trim(), content);
      const supabase = getSupabaseClient();
      const enriched = await enrichFactPlusImportCandidates(supabase, parsed.documents);

      res.json({
        source: parsed.source,
        totalParsed: enriched.length,
        documents: enriched
      });
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : 'Não foi possível interpretar o ficheiro FactPlus enviado.'
      });
    }
  });

  router.post('/admin/factplus/import-documents', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { documents, notifyParents } = (req.body ?? {}) as {
      documents?: unknown;
      notifyParents?: boolean;
    };

    if (!Array.isArray(documents) || documents.length === 0) {
      res.status(400).json({ error: 'Selecione pelo menos um documento da FactPlus para importar.' });
      return;
    }
    if (documents.length > 500) {
      res.status(400).json({ error: 'O limite máximo por importação é de 500 documentos.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const [existingRes, studentsRes] = await Promise.all([
        supabase.from('financial_records').select('invoice_number, factplus_reference'),
        supabase.from('students').select('id, name, classroom_name, responsible_name, guardian_user_id')
      ]);

      if (existingRes.error) throw existingRes.error;
      if (studentsRes.error) throw studentsRes.error;

      const existingInvNums = new Set<string>();
      const existingFpRefs = new Set<string>();
      for (const r of existingRes.data ?? []) {
        if (r.invoice_number) existingInvNums.add(String(r.invoice_number).trim().toLowerCase());
        if (r.factplus_reference) existingFpRefs.add(String(r.factplus_reference).trim().toLowerCase());
      }

      const studentById = new Map<string, (typeof studentsRes.data)[number]>();
      for (const st of studentsRes.data ?? []) {
        studentById.set(st.id, st);
      }

      const importedRecords: Array<Record<string, unknown>> = [];
      let skippedCount = 0;
      let schemaColumnWarning = false;
      const affectedStudentIds = new Set<string>();

      for (const rawDoc of documents) {
        if (!rawDoc || typeof rawDoc !== 'object') {
          skippedCount += 1;
          continue;
        }
        const doc = rawDoc as Record<string, unknown>;
        const invoiceNumber = typeof doc.invoiceNumber === 'string' ? doc.invoiceNumber.trim() : '';
        const factplusReference =
          typeof doc.factplusReference === 'string' && doc.factplusReference.trim()
            ? doc.factplusReference.trim()
            : null;
        const amount = Number(doc.amount);
        if (!invoiceNumber || !Number.isFinite(amount) || amount <= 0) {
          skippedCount += 1;
          continue;
        }

        const invKey = invoiceNumber.toLowerCase();
        const refKey = (factplusReference || '').toLowerCase();
        if (existingInvNums.has(invKey) || (Boolean(refKey) && existingFpRefs.has(refKey))) {
          skippedCount += 1;
          continue;
        }

        const linkedStudentId =
          typeof doc.studentId === 'string' && studentById.has(doc.studentId.trim())
            ? doc.studentId.trim()
            : null;
        const linkedStudent = linkedStudentId ? studentById.get(linkedStudentId) : null;

        const studentName =
          linkedStudent?.name ||
          (typeof doc.studentName === 'string' && doc.studentName.trim()) ||
          (typeof doc.guardianName === 'string' && doc.guardianName.trim()) ||
          'Aluno FactPlus';
        const guardianName =
          (typeof doc.guardianName === 'string' && doc.guardianName.trim()) ||
          linkedStudent?.responsible_name ||
          'Encarregado de Educação';
        const classGroup =
          linkedStudent?.classroom_name ||
          (typeof doc.classGroup === 'string' && doc.classGroup.trim()) ||
          'Importado FactPlus';
        const guardianUserId = linkedStudent?.guardian_user_id || null;

        const rawNif = typeof doc.nif === 'string' ? doc.nif.replace(/\s+/g, '') : '999999999';
        const cleanNif = /^(999999999|\d{9,10})$/.test(rawNif) ? rawNif : '999999999';
        const resolvedStatus: 'Liquidado' | 'Pendente' | 'Aviso Enviado' =
          doc.status === 'Liquidado' || doc.status === 'Aviso Enviado' ? doc.status : 'Pendente';
        const dueDate = formatDatePtDisplay(
          typeof doc.dueDate === 'string' ? doc.dueDate : typeof doc.issueDate === 'string' ? doc.issueDate : undefined
        );

        const { data: inserted, error: insertErr } = await supabase
          .from('financial_records')
          .insert({
            student_id: linkedStudentId,
            guardian_user_id: guardianUserId,
            student_name: studentName,
            guardian_name: guardianName,
            nif: cleanNif,
            class_group: classGroup,
            description:
              typeof doc.description === 'string' && doc.description.trim()
                ? doc.description.trim().slice(0, 240)
                : 'Mensalidade Escolar (FactPlus)',
            amount,
            payment_method:
              typeof doc.paymentMethod === 'string' && doc.paymentMethod.trim()
                ? doc.paymentMethod.trim()
                : 'FactPlus / AGT',
            status: resolvedStatus,
            invoice_number: invoiceNumber,
            due_date: dueDate,
            paid_date: resolvedStatus === 'Liquidado' ? formatDatePtDisplay(typeof doc.issueDate === 'string' ? doc.issueDate : undefined) : null
          })
          .select('*')
          .single();

        if (insertErr) {
          const errCode = (insertErr as { code?: string }).code;
          if (errCode === '23505') {
            skippedCount += 1;
            continue;
          }
          throw insertErr;
        }

        existingInvNums.add(invKey);
        if (refKey) existingFpRefs.add(refKey);
        if (linkedStudentId) affectedStudentIds.add(linkedStudentId);

        const taxRateVal =
          doc.taxRate !== undefined && [0, 5, 7, 14].includes(Number(doc.taxRate)) ? Number(doc.taxRate) : 0;
        const qtyVal =
          doc.quantity !== undefined && Number.isFinite(Number(doc.quantity)) && Number(doc.quantity) > 0
            ? Number(doc.quantity)
            : 1;
        const unitPriceVal =
          doc.unitPrice !== undefined && Number.isFinite(Number(doc.unitPrice)) && Number(doc.unitPrice) > 0
            ? Number(doc.unitPrice)
            : Number((amount / (qtyVal * (1 + taxRateVal / 100))).toFixed(2));
        const fpStatusLabel =
          typeof doc.factplusStatus === 'string' && doc.factplusStatus.trim()
            ? doc.factplusStatus.trim()
            : 'Importada FactPlus';
        const fpMessage =
          typeof doc.observation === 'string' && doc.observation.trim()
            ? doc.observation.trim()
            : `Documento importado do sistema FactPlus (${invoiceNumber}).`;

        const extendedUpdate = {
          factplus_reference: factplusReference,
          factplus_status: fpStatusLabel,
          factplus_validated_at: new Date().toISOString(),
          factplus_message: fpMessage,
          tax_rate: taxRateVal,
          tax_exemption_code: taxRateVal === 0 ? String(doc.taxExemptionCode || 'M10') : null,
          currency: doc.currency === 'USD' || doc.currency === 'EUR' ? doc.currency : 'AOA',
          client_address:
            typeof doc.clientAddress === 'string' && doc.clientAddress.trim()
              ? doc.clientAddress.trim()
              : 'Luanda, Angola',
          client_city:
            typeof doc.clientCity === 'string' && doc.clientCity.trim() ? doc.clientCity.trim() : 'Luanda',
          item_code:
            typeof doc.itemCode === 'string' && doc.itemCode.trim() ? doc.itemCode.trim().slice(0, 40) : 'PROP-EDU',
          quantity: qtyVal,
          unit_price: unitPriceVal,
          retention_rate: 0,
          factplus_doc_type:
            typeof doc.docType === 'string' && doc.docType.trim() ? doc.docType.trim() : 'factura',
          factplus_observation: fpMessage
        };

        const { data: updatedRec, error: extErr } = await supabase
          .from('financial_records')
          .update(extendedUpdate)
          .eq('id', inserted.id)
          .select('*')
          .maybeSingle();

        let finalRec = inserted;
        if (extErr) {
          const errCode = (extErr as { code?: string }).code;
          if (errCode === '42703' || errCode === 'PGRST204') {
            schemaColumnWarning = true;
            finalRec = { ...inserted, ...extendedUpdate };
          }
        } else if (updatedRec) {
          finalRec = updatedRec;
        }

        importedRecords.push(finalRec);

        if (notifyParents && finalRec.guardian_user_id) {
          await dispatchGuardianInvoiceNotification({
            supabase,
            record: finalRec,
            eventType: 'invoice_created',
            title: `Fatura sincronizada (${finalRec.invoice_number})`,
            body: `${finalRec.student_name} · ${finalRec.description} — Kz ${Number(finalRec.amount || 0).toLocaleString('pt-PT')}`
          });
        }
      }

      for (const stId of affectedStudentIds) {
        await syncStudentFinancialStatus(supabase, stId);
      }

      res.status(201).json({
        importedCount: importedRecords.length,
        skippedCount,
        schemaColumnWarning,
        records: importedRecords
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao importar faturas da FactPlus.');
    }
  });

  router.post('/admin/financial/:id/send-factplus', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { email, subject, message } = (req.body ?? {}) as {
      email?: string;
      subject?: string;
      message?: string;
    };

    if (!isFactPlusConfigured()) {
      res.status(503).json({
        error: 'O envio por e-mail via FactPlus aguarda ativação no servidor.'
      });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data: record, error: fetchError } = await supabase
        .from('financial_records')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!record) {
        res.status(404).json({ error: 'Fatura não encontrada.' });
        return;
      }
      if (!record.factplus_reference) {
        res.status(400).json({ error: 'Esta fatura ainda não possui referência certificada na FactPlus.' });
        return;
      }

      let targetEmail =
        typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
          ? email.trim()
          : '';
      if (!targetEmail && record.guardian_user_id) {
        const { data: guardianUser } = await supabase
          .from('portal_users')
          .select('email')
          .eq('id', record.guardian_user_id)
          .maybeSingle();
        if (guardianUser?.email) targetEmail = guardianUser.email;
      }

      if (!targetEmail) {
        res.status(400).json({ error: 'Informe um endereço de e-mail válido do encarregado para envio.' });
        return;
      }

      const docType: 'factura' | 'factura-recibo' =
        record.factplus_doc_type === 'factura-recibo' || String(record.invoice_number).startsWith('FR')
          ? 'factura-recibo'
          : 'factura';

      const sendRes = await sendFactPlusDocument(String(record.factplus_reference), docType, {
        address: targetEmail,
        subject:
          typeof subject === 'string' && subject.trim()
            ? subject.trim().slice(0, 140)
            : `Fatura ${record.invoice_number} — Jardim Escola da Mayelin`,
        message:
          typeof message === 'string' && message.trim()
            ? message.trim().slice(0, 500)
            : `Caro(a) ${record.guardian_name}, enviamos em anexo a fatura ${record.invoice_number} referente a ${record.student_name} (${record.description}).`
      });

      if (!sendRes.success) {
        res.status(400).json({ error: sendRes.message });
        return;
      }

      res.json({ ok: true, message: sendRes.message });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Erro ao enviar fatura pela FactPlus.';
      res.status(502).json({ error: errMsg });
    }
  });

  router.post('/admin/announcements', requireAuth, requireRole(['admin']), requireDirectionScope(['geral', 'pedagogica']), async (req: AuthRequest, res) => {
    const { title, content, channels, target, priority, authorizationsRequired, attachment } = req.body ?? {};
    let parsedAttachment: ReturnType<typeof parseValidatedAnnouncementAttachment> = null;
    try {
      if (attachment !== undefined && attachment !== null) {
        parsedAttachment = parseValidatedAnnouncementAttachment(attachment);
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Documento anexo inválido.' });
      return;
    }

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    const trimmedContent = typeof content === 'string' ? content.trim() : '';
    const finalContent =
      trimmedContent || (parsedAttachment ? `Consulte o documento anexo: ${parsedAttachment.name}` : '');

    if (!trimmedTitle || !finalContent) {
      res.status(400).json({ error: 'Título e conteúdo ou documento da circular são obrigatórios.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { count: studentCount } = await supabase.from('students').select('id', { count: 'exact', head: true });
      const totalRecipients = studentCount || 0;
      const scopeLabel =
        req.user?.directionScope === 'pedagogica' ? 'Direcção Pedagógica' : 'Direcção Geral';
      const authorLabel = req.user?.name ? `${req.user.name} (${scopeLabel})` : scopeLabel;

      const basePayload = {
        title: trimmedTitle,
        content: finalContent,
        channels: Array.isArray(channels) && channels.length > 0 ? channels.map(String) : ['App Push', 'E-mail'],
        target: ['todos', 'pais', 'educadoras', 'professores'].includes(target) ? target : 'todos',
        priority: ['normal', 'importante', 'urgente'].includes(priority) ? priority : 'normal',
        author: authorLabel,
        open_rate: 100,
        recipient_count: totalRecipients,
        authorizations_required: Boolean(authorizationsRequired),
        authorizations_signed_count: 0,
        authorizations_total: totalRecipients,
        status: 'Enviada'
      };

      const insertPayload = parsedAttachment
        ? {
            ...basePayload,
            attachment_name: parsedAttachment.name,
            attachment_type: parsedAttachment.type,
            attachment_size: parsedAttachment.size,
            attachment_data: parsedAttachment.dataUrl
          }
        : basePayload;

      let schemaColumnWarning = false;
      let { data, error } = await supabase
        .from('announcements')
        .insert(insertPayload)
        .select('*')
        .single();

      if (error && parsedAttachment) {
        const errCode = (error as { code?: string }).code;
        if (errCode === '42703' || errCode === 'PGRST204') {
          schemaColumnWarning = true;
          const fallbackRes = await supabase
            .from('announcements')
            .insert(basePayload)
            .select('*')
            .single();
          data = fallbackRes.data;
          error = fallbackRes.error;
        }
      }

      if (error) throw error;
      res.status(201).json({
        announcement: stripAnnouncementAttachmentData(data),
        schemaColumnWarning
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao publicar circular.');
    }
  });

  router.get('/announcements/:id/attachment', requireAuth, async (req: AuthRequest, res) => {
    const { id } = req.params;
    try {
      const supabase = getSupabaseClient();
      const { data: ann, error } = await supabase
        .from('announcements')
        .select('id, target, attachment_name, attachment_type, attachment_data')
        .eq('id', id)
        .maybeSingle();

      if (error) throw error;
      if (!ann || !ann.attachment_data) {
        res.status(404).json({ error: 'Documento anexo não encontrado.' });
        return;
      }

      const role = req.user?.role;
      const allowedByRole =
        role === 'admin' ||
        (role === 'educador' && ['todos', 'educadoras', 'professores'].includes(ann.target)) ||
        (role === 'pais' && ['todos', 'pais'].includes(ann.target));

      if (!allowedByRole) {
        res.status(403).json({ error: 'Sem permissão para aceder a este documento.' });
        return;
      }

      const match = String(ann.attachment_data).match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!match || !ALLOWED_ANNOUNCEMENT_MIME_TYPES.has(match[1].toLowerCase())) {
        res.status(400).json({ error: 'Documento anexo inválido ou corrompido.' });
        return;
      }

      const fileBuffer = Buffer.from(match[2], 'base64');
      const safeName = sanitizeAnnouncementFilename(String(ann.attachment_name || 'circular-documento'));

      res.setHeader('Content-Type', match[1].toLowerCase());
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(fileBuffer);
    } catch (error) {
      sendDbError(res, error, 'Erro ao descarregar documento anexo.');
    }
  });

  router.patch('/admin/appointments/:id', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { status, notes } = req.body ?? {};
    try {
      const supabase = getSupabaseClient();
      const updates: Record<string, unknown> = {};
      if (['Agendada', 'Confirmada', 'Realizada', 'Cancelada'].includes(status)) updates.status = status;
      if (typeof notes === 'string') updates.notes = notes.trim();

      const { data, error } = await supabase
        .from('visit_appointments')
        .update(updates)
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      res.json({ appointment: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar visita.');
    }
  });

  router.patch('/admin/authorizations/:id', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!['Aprovado', 'Pendente'].includes(status)) {
      res.status(400).json({ error: 'Estado inválido.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('pickup_authorizations')
        .update({ status })
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      res.json({ authorization: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar autorização de retirada.');
    }
  });

  // ============================================================================
  // DIRECÇÃO PEDAGÓGICA WORKSPACE ROUTES (ISOLADO DE FINANÇAS E CREDENCIAIS)
  // ============================================================================
  router.get('/pedagogica/overview', requireAuth, requireRole(['admin']), requireDirectionScope(['pedagogica']), async (_req: AuthRequest, res) => {
    const today = new Date().toISOString().split('T')[0];

    try {
      const supabase = getSupabaseClient();
      const [classesRes, studentsRes, staffRes, attendanceRes, obsRes, lessonsRes, incidentsRes, announcementsRes] =
        await Promise.all([
          supabase.from('classrooms').select('*').order('created_at', { ascending: true }),
          supabase.from('students').select('*').order('student_number', { ascending: true }),
          supabase
            .from('portal_users')
            .select('id, name, email, role, title, avatar_letter, nif, phone, access_level, department, two_factor_enabled, status, last_access, created_at')
            .order('created_at', { ascending: false }),
          supabase.from('attendance_records').select('*').eq('attendance_date', today),
          supabase.from('child_observations').select('*').order('created_at', { ascending: false }),
          supabase.from('lesson_plans').select('*').order('created_at', { ascending: false }),
          supabase.from('pedagogical_incidents').select('*').order('created_at', { ascending: false }),
          supabase.from('announcements').select('*').order('created_at', { ascending: false })
        ]);

      for (const r of [classesRes, studentsRes, staffRes, attendanceRes, obsRes, lessonsRes, incidentsRes, announcementsRes]) {
        if (r.error) throw r.error;
      }

      const pedagogicalTeam = (staffRes.data ?? []).filter((member) => {
        if (member.role === 'educador') return true;
        const level = `${member.access_level || ''} ${member.department || ''}`.toLowerCase();
        return level.includes('pedagóg') || level.includes('pedagog') || level.includes('spo');
      });
      const [relStore, phoneStore] = await Promise.all([
        loadRelationshipStore(supabase),
        loadPhoneStore(supabase)
      ]);
      const userPhoneById = new Map<string, string>();
      for (const u of staffRes.data ?? []) {
        if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
          userPhoneById.set(String(u.id), u.phone.trim());
        }
      }

      res.json({
        classrooms: sortClassroomsByTypeAndName(classesRes.data ?? []),
        students: attachRelationshipsToStudents(studentsRes.data ?? [], relStore, phoneStore, userPhoneById),
        educators: attachRelationshipsToUsers(pedagogicalTeam, relStore),
        attendanceRecords: attendanceRes.data ?? [],
        observations: obsRes.data ?? [],
        lessonPlans: lessonsRes.data ?? [],
        incidents: incidentsRes.data ?? [],
        announcements: (announcementsRes.data ?? []).map((a) => stripAnnouncementAttachmentData(a))
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao carregar o espaço da Direcção Pedagógica.');
    }
  });

  // ============================================================================
  // EDUCADORA (TIA) WORKSPACE ROUTES
  // ============================================================================
  router.get('/educator/workspace', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const classroomParam = typeof req.query.classroom === 'string' ? req.query.classroom.trim() : '';
    const today = new Date().toISOString().split('T')[0];

    try {
      const supabase = getSupabaseClient();
      const [classesRes, studentsRes, attendanceRes, obsRes, lessonsRes, incidentsRes] = await Promise.all([
        supabase.from('classrooms').select('*').order('created_at', { ascending: true }),
        classroomParam
          ? supabase.from('students').select('*').eq('classroom_name', classroomParam).order('student_number', { ascending: true })
          : supabase.from('students').select('*').order('student_number', { ascending: true }),
        supabase.from('attendance_records').select('*').eq('attendance_date', today),
        classroomParam
          ? supabase.from('child_observations').select('*').eq('classroom_name', classroomParam).order('created_at', { ascending: false })
          : supabase.from('child_observations').select('*').order('created_at', { ascending: false }),
        classroomParam
          ? supabase.from('lesson_plans').select('*').eq('classroom_name', classroomParam).order('created_at', { ascending: false })
          : supabase.from('lesson_plans').select('*').order('created_at', { ascending: false }),
        supabase.from('pedagogical_incidents').select('*').order('created_at', { ascending: false })
      ]);

      for (const r of [classesRes, studentsRes, attendanceRes, obsRes, lessonsRes, incidentsRes]) {
        if (r.error) throw r.error;
      }

      const [relStore, phoneStore] = await Promise.all([
        loadRelationshipStore(supabase),
        loadPhoneStore(supabase)
      ]);

      res.json({
        classrooms: sortClassroomsByTypeAndName(classesRes.data ?? []),
        students: attachRelationshipsToStudents(studentsRes.data ?? [], relStore, phoneStore),
        attendanceRecords: attendanceRes.data ?? [],
        observations: obsRes.data ?? [],
        lessonPlans: lessonsRes.data ?? [],
        incidents: incidentsRes.data ?? []
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao carregar o espaço da Educadora (Tia).');
    }
  });

  router.post('/educator/attendance', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const { studentId, studentNumber, studentName, classroomName, status, justification, markAllPresent } = req.body ?? {};
    const today = new Date().toISOString().split('T')[0];
    const recordedBy = formatEducatorNameServer(req.user?.name || 'Tia Educadora');

    try {
      const supabase = getSupabaseClient();

      if (markAllPresent && typeof classroomName === 'string' && classroomName.trim()) {
        const { data: classStudents, error: stErr } = await supabase
          .from('students')
          .select('id, student_number, name, classroom_name')
          .eq('classroom_name', classroomName.trim());

        if (stErr) throw stErr;
        if (!classStudents || classStudents.length === 0) {
          res.json({ records: [] });
          return;
        }

        const rows = classStudents.map((s) => ({
          student_id: s.id,
          student_number: s.student_number,
          student_name: s.name,
          classroom_name: s.classroom_name,
          attendance_date: today,
          status: 'Presente',
          justification: null,
          recorded_by: recordedBy
        }));

        const { data, error } = await supabase
          .from('attendance_records')
          .upsert(rows, { onConflict: 'student_name,classroom_name,attendance_date' })
          .select('*');

        if (error) throw error;
        res.json({ records: data ?? [] });
        return;
      }

      if (
        typeof studentName !== 'string' ||
        !studentName.trim() ||
        typeof classroomName !== 'string' ||
        !classroomName.trim() ||
        !['Presente', 'Ausente', 'Atrasado'].includes(status)
      ) {
        res.status(400).json({ error: 'Dados da chamada inválidos.' });
        return;
      }

      const { data, error } = await supabase
        .from('attendance_records')
        .upsert(
          {
            student_id: typeof studentId === 'string' ? studentId : null,
            student_number: Number(studentNumber) || 1,
            student_name: studentName.trim(),
            classroom_name: classroomName.trim(),
            attendance_date: today,
            status,
            justification: typeof justification === 'string' && justification.trim() ? justification.trim() : null,
            recorded_by: recordedBy
          },
          { onConflict: 'student_name,classroom_name,attendance_date' }
        )
        .select('*')
        .single();

      if (error) throw error;
      res.json({ record: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar presença.');
    }
  });

  router.post('/educator/observations', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const { studentId, studentNumber, studentName, classroomName, category, priority, title, text, notifiedParents } = req.body ?? {};
    const allowedCategories = [
      'Adaptação & Emoções',
      'Alimentação & Apetite',
      'Soninho & Repouso',
      'Desenvolvimento Motor',
      'Linguagem & Interação',
      'Saúde & Cuidados'
    ];
    const allowedPriorities = ['Rotina', 'Importante', 'Conquista / Marco'];

    if (
      typeof studentName !== 'string' ||
      !studentName.trim() ||
      typeof classroomName !== 'string' ||
      !classroomName.trim() ||
      !allowedCategories.includes(category) ||
      !allowedPriorities.includes(priority) ||
      typeof text !== 'string' ||
      !text.trim()
    ) {
      res.status(400).json({ error: 'Preencha todos os campos da observação sobre a criança.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const recordedBy = formatEducatorNameServer(req.user?.name || 'Tia Educadora');

      let resolvedStudentId: string | null = typeof studentId === 'string' && studentId.trim() ? studentId : null;
      let resolvedNumber = Number(studentNumber) || 1;
      if (!resolvedStudentId) {
        const { data: st } = await supabase
          .from('students')
          .select('id, student_number')
          .eq('name', studentName.trim())
          .maybeSingle();
        if (st) {
          resolvedStudentId = st.id;
          resolvedNumber = st.student_number;
        }
      }

      const { data, error } = await supabase
        .from('child_observations')
        .insert({
          student_id: resolvedStudentId,
          student_number: resolvedNumber,
          student_name: studentName.trim(),
          classroom_name: classroomName.trim(),
          category,
          priority,
          title: typeof title === 'string' && title.trim() ? title.trim() : `${category} • Registo da Tia`,
          text: text.trim(),
          recorded_by: recordedBy,
          notified_parents: notifiedParents !== false
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ observation: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao guardar observação.');
    }
  });

  router.delete('/educator/observations/:id', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase.from('child_observations').delete().eq('id', id);
      if (error) throw error;
      res.json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao remover observação.');
    }
  });

  router.post('/educator/lessons', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const { classroomName, subject, title, lessonDate, timeSlot, room, summary } = req.body ?? {};
    if (
      typeof subject !== 'string' ||
      !subject.trim() ||
      typeof title !== 'string' ||
      !title.trim() ||
      typeof summary !== 'string' ||
      !summary.trim()
    ) {
      res.status(400).json({ error: 'Área lúdica, título e descrição da atividade são obrigatórios.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('lesson_plans')
        .insert({
          classroom_name: typeof classroomName === 'string' && classroomName.trim() ? classroomName.trim() : 'Geral',
          subject: subject.trim(),
          title: title.trim(),
          lesson_date: typeof lessonDate === 'string' && lessonDate.trim() ? lessonDate.trim() : 'Esta semana',
          time_slot: typeof timeSlot === 'string' && timeSlot.trim() ? timeSlot.trim() : '09:30 - 10:30',
          room: typeof room === 'string' && room.trim() ? room.trim() : 'Sala de Atividades',
          summary: summary.trim(),
          attachments: [],
          status: 'Planeada',
          created_by:
            req.user?.role === 'admin'
              ? `${req.user.name} (${req.user.directionScope === 'pedagogica' ? 'Direcção Pedagógica' : 'Direcção'})`
              : formatEducatorNameServer(req.user?.name || 'Tia Educadora')
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ lesson: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao criar plano de atividades.');
    }
  });

  router.post('/educator/incidents', requireAuth, requireRole(['educador', 'admin']), async (req: AuthRequest, res) => {
    const { studentName, type, title, description, spoReferral, notifiedFamily, teacherNote } = req.body ?? {};
    if (
      typeof studentName !== 'string' ||
      !studentName.trim() ||
      !['Mérito Positivo', 'Apoio Socioemocional'].includes(type) ||
      typeof title !== 'string' ||
      !title.trim() ||
      typeof description !== 'string' ||
      !description.trim()
    ) {
      res.status(400).json({ error: 'Dados do registo pedagógico inválidos.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('pedagogical_incidents')
        .insert({
          student_name: studentName.trim(),
          type,
          title: title.trim(),
          description: description.trim(),
          incident_date: `Hoje às ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`,
          spo_referral: Boolean(spoReferral),
          notified_family: Boolean(notifiedFamily),
          teacher_note: typeof teacherNote === 'string' ? teacherNote.trim() : null,
          created_by:
            req.user?.role === 'admin'
              ? `${req.user.name} (${req.user.directionScope === 'pedagogica' ? 'Direcção Pedagógica' : 'Direcção'})`
              : formatEducatorNameServer(req.user?.name || 'Tia Educadora')
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ incident: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar ocorrência pedagógica.');
    }
  });

  // ============================================================================
  // GUARDIAN (PAIS / ENCARREGADOS) WORKSPACE ROUTES
  // ============================================================================
  router.get('/guardian/workspace', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    try {
      const supabase = getSupabaseClient();
      const isAdmin = req.user?.role === 'admin';
      const userId = req.user?.id || '';

      const studentsQuery = supabase.from('students').select('*').order('student_number', { ascending: true });
      const { data: children, error: childErr } = isAdmin
        ? await studentsQuery
        : await studentsQuery.eq('guardian_user_id', userId);

      if (childErr) throw childErr;
      const childIds = (children ?? []).map((c) => c.id);

      const [routineRes, obsRes, financeRes, messagesRes, consentsRes, pickupsRes, announcementsRes] =
        await Promise.all([
          childIds.length > 0
            ? supabase.from('routine_logs').select('*').in('student_id', childIds).order('created_at', { ascending: false })
            : Promise.resolve({ data: [], error: null }),
          childIds.length > 0
            ? supabase
                .from('child_observations')
                .select('*')
                .in('student_id', childIds)
                .eq('notified_parents', true)
                .order('created_at', { ascending: false })
            : Promise.resolve({ data: [], error: null }),
          isAdmin
            ? supabase.from('financial_records').select('*').order('created_at', { ascending: false })
            : supabase.from('financial_records').select('*').eq('guardian_user_id', userId).order('created_at', { ascending: false }),
          isAdmin
            ? supabase.from('portal_messages').select('*').order('created_at', { ascending: false })
            : supabase.from('portal_messages').select('*').eq('guardian_user_id', userId).order('created_at', { ascending: false }),
          isAdmin
            ? supabase.from('digital_consents').select('*').order('created_at', { ascending: false })
            : supabase.from('digital_consents').select('*').eq('guardian_user_id', userId).order('created_at', { ascending: false }),
          isAdmin
            ? supabase.from('pickup_authorizations').select('*').order('created_at', { ascending: false })
            : supabase.from('pickup_authorizations').select('*').eq('guardian_user_id', userId).order('created_at', { ascending: false }),
          supabase.from('announcements').select('*').in('target', ['todos', 'pais']).order('created_at', { ascending: false })
        ]);

      for (const r of [routineRes, obsRes, financeRes, messagesRes, consentsRes, pickupsRes, announcementsRes]) {
        if (r.error) throw r.error;
      }

      const guardianIds = Array.from(
        new Set(
          (children ?? [])
            .map((c) => (c.guardian_user_id ? String(c.guardian_user_id) : ''))
            .filter(Boolean)
        )
      );
      const [relStore, phoneStore, guardianPhonesRes] = await Promise.all([
        loadRelationshipStore(supabase),
        loadPhoneStore(supabase),
        guardianIds.length > 0
          ? supabase.from('portal_users').select('id, phone').in('id', guardianIds)
          : Promise.resolve({ data: [], error: null })
      ]);
      const userPhoneById = new Map<string, string>();
      for (const u of guardianPhonesRes.data ?? []) {
        if (u.id && typeof u.phone === 'string' && u.phone.trim()) {
          userPhoneById.set(String(u.id), u.phone.trim());
        }
      }

      res.json({
        children: attachRelationshipsToStudents(children ?? [], relStore, phoneStore, userPhoneById),
        routineLogs: routineRes.data ?? [],
        observations: obsRes.data ?? [],
        financialRecords: financeRes.data ?? [],
        messages: messagesRes.data ?? [],
        consents: consentsRes.data ?? [],
        pickupAuthorizations: pickupsRes.data ?? [],
        announcements: (announcementsRes.data ?? []).map((a) => stripAnnouncementAttachmentData(a))
      });
    } catch (error) {
      sendDbError(res, error, 'Erro ao carregar o portal dos encarregados.');
    }
  });

  router.post('/guardian/authorizations', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const { studentId, personName, relationship, documentId, phone, authDate, timeLimit } = req.body ?? {};
    if (
      typeof personName !== 'string' ||
      !personName.trim() ||
      typeof relationship !== 'string' ||
      !relationship.trim() ||
      typeof documentId !== 'string' ||
      !documentId.trim()
    ) {
      res.status(400).json({ error: 'Preencha os dados da pessoa autorizada.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      if (req.user?.role === 'pais' && typeof studentId === 'string' && studentId.trim()) {
        const { data: st } = await supabase
          .from('students')
          .select('guardian_user_id')
          .eq('id', studentId)
          .maybeSingle();
        if (st && st.guardian_user_id !== req.user.id) {
          res.status(403).json({ error: 'Sem permissão para esta criança.' });
          return;
        }
      }

      const { data, error } = await supabase
        .from('pickup_authorizations')
        .insert({
          student_id: typeof studentId === 'string' && studentId.trim() ? studentId : null,
          guardian_user_id: req.user?.id || null,
          person_name: personName.trim(),
          relationship: relationship.trim(),
          document_id: documentId.trim(),
          phone: typeof phone === 'string' ? phone.trim() : '',
          auth_date: typeof authDate === 'string' && authDate.trim() ? authDate.trim() : new Date().toLocaleDateString('pt-PT'),
          time_limit: typeof timeLimit === 'string' && timeLimit.trim() ? timeLimit.trim() : '18:30',
          status: 'Pendente'
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ authorization: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar autorização de retirada.');
    }
  });

  router.post('/guardian/consents/:id/sign', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { pin } = req.body ?? {};
    if (typeof pin !== 'string' || pin.trim().length < 4) {
      res.status(400).json({ error: 'Insira um código PIN de pelo menos 4 dígitos.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data: consent, error: fetchErr } = await supabase
        .from('digital_consents')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!consent) {
        res.status(404).json({ error: 'Consentimento não encontrado.' });
        return;
      }
      if (req.user?.role === 'pais' && consent.guardian_user_id && consent.guardian_user_id !== req.user.id) {
        res.status(403).json({ error: 'Sem permissão para assinar este documento.' });
        return;
      }

      const signatureHash = `sha256-${crypto
        .createHash('sha256')
        .update(`${id}:${req.user?.id}:${Date.now()}`)
        .digest('hex')
        .slice(0, 24)}`;

      const { data: updated, error: updErr } = await supabase
        .from('digital_consents')
        .update({
          signed: true,
          signer: `${req.user?.name || 'Encarregado'} (PIN Validado)`,
          signature_hash: signatureHash,
          signed_at: new Date().toISOString()
        })
        .eq('id', id)
        .select('*')
        .single();

      if (updErr) throw updErr;
      res.json({ consent: updated });
    } catch (error) {
      sendDbError(res, error, 'Erro ao assinar autorização.');
    }
  });

  router.post('/guardian/messages', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const { studentId, recipientName, subject, message } = req.body ?? {};
    if (
      typeof recipientName !== 'string' ||
      !recipientName.trim() ||
      typeof subject !== 'string' ||
      !subject.trim() ||
      typeof message !== 'string' ||
      !message.trim()
    ) {
      res.status(400).json({ error: 'Destinatário, assunto e mensagem são obrigatórios.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('portal_messages')
        .insert({
          student_id: typeof studentId === 'string' && studentId.trim() ? studentId : null,
          guardian_user_id: req.user?.id || null,
          sender_role: 'Encarregado de Educação',
          sender_name: req.user?.name || 'Encarregado',
          recipient_name: recipientName.trim(),
          subject: subject.trim(),
          preview: message.trim(),
          unread: false
        })
        .select('*')
        .single();

      if (error) throw error;
      res.status(201).json({ message: data });
    } catch (error) {
      sendDbError(res, error, 'Erro ao enviar mensagem.');
    }
  });

  router.post('/guardian/payments/:id/pay', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const { id } = req.params;
    const { method } = req.body ?? {};
    try {
      const supabase = getSupabaseClient();
      const { data: rec, error: fetchErr } = await supabase
        .from('financial_records')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!rec) {
        res.status(404).json({ error: 'Fatura não encontrada.' });
        return;
      }
      if (req.user?.role === 'pais' && rec.guardian_user_id && rec.guardian_user_id !== req.user.id) {
        res.status(403).json({ error: 'Sem permissão para liquidar esta fatura.' });
        return;
      }
      if (rec.status === 'Liquidado') {
        res.json({ record: rec });
        return;
      }

      const { data: updated, error: updErr } = await supabase
        .from('financial_records')
        .update({
          status: 'Liquidado',
          payment_method: typeof method === 'string' && method.trim() ? method.trim() : 'Multicaixa Express (MCX)',
          paid_date: new Date().toLocaleDateString('pt-PT')
        })
        .eq('id', id)
        .select('*')
        .single();

      if (updErr) throw updErr;
      await syncStudentFinancialStatus(supabase, updated?.student_id);

      if (updated?.factplus_reference && isFactPlusConfigured()) {
        try {
          await alterFactPlusDocument(String(updated.factplus_reference), 'factura', 'settled');
        } catch {
          // Do not block guardian payment if FactPlus status sync fails
        }
      }

      res.json({ record: updated });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar pagamento.');
    }
  });

  // ============================================================================
  // NOTIFICAÇÕES EM TEMPO REAL (SSE) & WEB PUSH (ADMIN + ENCARREGADOS)
  // ============================================================================
  router.get('/admin/push/vapid-status', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (_req, res) => {
    try {
      const supabase = getSupabaseClient();
      const { publicKey: _omitted, ...safeStatus } = await ensureVapidKeysInDb(supabase, { rotate: false });
      res.json(safeStatus);
    } catch (error) {
      sendDbError(res, error, 'Erro ao verificar configuração Push em portal_config.');
    }
  });

  router.post('/admin/push/generate-vapid', requireAuth, requireRole(['admin']), requireDirectionScope(['geral']), async (req: AuthRequest, res) => {
    const rotate = Boolean((req.body as { rotate?: unknown } | undefined)?.rotate);
    try {
      const supabase = getSupabaseClient();
      const { publicKey: _omitted, ...safeStatus } = await ensureVapidKeysInDb(supabase, { rotate });
      if (safeStatus.schemaMissing) {
        res.status(503).json({
          error: 'A tabela portal_config ainda não existe no Supabase. Execute primeiro o script supabase/schema.sql no SQL Editor.'
        });
        return;
      }
      res.json({ ok: true, ...safeStatus });
    } catch (error) {
      sendDbError(res, error, 'Erro ao gerar e gravar chaves Push em portal_config.');
    }
  });

  router.get('/guardian/push/vapid-public-key', requireAuth, requireRole(['pais', 'admin']), async (_req, res) => {
    try {
      const supabase = isSupabaseConfigured() ? getSupabaseClient() : undefined;
      const keys = await getVapidKeys(supabase);
      res.json({ publicKey: keys.publicKey });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao obter chave pública Push.';
      res.status(500).json({ error: msg });
    }
  });

  router.post('/guardian/push/subscribe', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    const { subscription } = req.body ?? {};
    const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
    const p256dh = typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
    const authKey = typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';

    if (!endpoint || !endpoint.startsWith('https://') || !p256dh || !authKey) {
      res.status(400).json({ error: 'Subscrição Web Push inválida.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase.from('push_subscriptions').upsert(
        {
          user_id: userId,
          endpoint,
          p256dh,
          auth: authKey,
          user_agent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 250) : null
        },
        { onConflict: 'endpoint' }
      );

      if (error) {
        const errCode = (error as { code?: string }).code;
        if (errCode === '42P01' || errCode === 'PGRST205') {
          res.json({ ok: true, schemaWarning: true });
          return;
        }
        throw error;
      }

      res.status(201).json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao registar subscrição Push.');
    }
  });

  router.delete('/guardian/push/subscribe', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    const { endpoint } = req.body ?? {};
    if (typeof endpoint !== 'string' || !endpoint.trim()) {
      res.status(400).json({ error: 'Endpoint obrigatório.' });
      return;
    }

    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', userId)
        .eq('endpoint', endpoint.trim());

      if (error) {
        const errCode = (error as { code?: string }).code;
        if (errCode !== '42P01' && errCode !== 'PGRST205') {
          throw error;
        }
      }
      res.json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao remover subscrição Push.');
    }
  });

  router.get('/guardian/notifications', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('portal_notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(40);

      if (error) {
        const errCode = (error as { code?: string }).code;
        if (errCode === '42P01' || errCode === 'PGRST205') {
          res.json({ notifications: [], unreadCount: 0, schemaWarning: true });
          return;
        }
        throw error;
      }

      const notifications = data ?? [];
      const unreadCount = notifications.filter((n) => !n.read).length;
      res.json({ notifications, unreadCount });
    } catch (error) {
      sendDbError(res, error, 'Erro ao carregar notificações.');
    }
  });

  router.post('/guardian/notifications/:id/read', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    const { id } = req.params;
    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase
        .from('portal_notifications')
        .update({ read: true })
        .eq('id', id)
        .eq('user_id', userId);

      if (error) {
        const errCode = (error as { code?: string }).code;
        if (errCode !== '42P01' && errCode !== 'PGRST205') throw error;
      }
      res.json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao atualizar notificação.');
    }
  });

  router.post('/guardian/notifications/read-all', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    try {
      const supabase = getSupabaseClient();
      const { error } = await supabase
        .from('portal_notifications')
        .update({ read: true })
        .eq('user_id', userId)
        .eq('read', false);

      if (error) {
        const errCode = (error as { code?: string }).code;
        if (errCode !== '42P01' && errCode !== 'PGRST205') throw error;
      }
      res.json({ ok: true });
    } catch (error) {
      sendDbError(res, error, 'Erro ao marcar notificações como lidas.');
    }
  });

  router.get('/guardian/notifications/stream', requireAuth, requireRole(['pais', 'admin']), async (req: AuthRequest, res) => {
    const userId = req.user!.id;
    const sinceRaw = typeof req.query.since === 'string' ? req.query.since.trim() : '';

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ userId, connectedAt: new Date().toISOString() })}\n\n`);

    // Replay any missed notifications created after `since` cursor on reconnect
    if (sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) && isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const { data: missed } = await supabase
          .from('portal_notifications')
          .select('*')
          .eq('user_id', userId)
          .gt('created_at', sinceRaw)
          .order('created_at', { ascending: true })
          .limit(20);

        for (const item of missed ?? []) {
          res.write(`id: ${item.id}\nevent: invoice_notification\ndata: ${JSON.stringify(item)}\n\n`);
        }
      } catch {
        // Gracefully ignore replay errors if table is not yet created
      }
    }

    const unsubscribe = subscribeNotificationStream(userId, res);
    req.on('close', () => {
      unsubscribe();
    });
  });

  // ============================================================================
  // ADMIN DATABASE RESET (DIRECÇÃO GERAL + VERIFICAÇÃO DE PALAVRA-PASSE)
  // ============================================================================
  router.post(
    '/admin/database/reset',
    requireAuth,
    requireRole(['admin']),
    requireDirectionScope(['geral']),
    async (req: AuthRequest, res) => {
      const { scope, confirmationText, currentPassword } = req.body ?? {};
      const validScopes = new Set(['operational', 'all_except_self', 'full_wipe']);

      if (typeof scope !== 'string' || !validScopes.has(scope)) {
        res.status(400).json({ error: 'Âmbito de reset inválido. Escolha uma opção válida.' });
        return;
      }

      if (typeof confirmationText !== 'string' || confirmationText.trim().toUpperCase() !== 'ZERAR') {
        res.status(400).json({ error: 'Escreva exatamente ZERAR para confirmar a eliminação dos dados.' });
        return;
      }

      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        res.status(400).json({ error: 'Indique a sua palavra-passe atual para confirmar esta operação.' });
        return;
      }

      try {
        const supabase = getSupabaseClient();
        const { data: userRow, error: userErr } = await supabase
          .from('portal_users')
          .select('id, password_hash')
          .eq('id', req.user!.id)
          .maybeSingle();

        if (userErr) throw userErr;
        if (!userRow || !userRow.password_hash || !verifyPassword(currentPassword, userRow.password_hash)) {
          res.status(401).json({ error: 'Palavra-passe atual incorreta. A base de dados não foi alterada.' });
          return;
        }

        const isMissingTableErr = (err: unknown): boolean => {
          const code = (err as { code?: string } | null)?.code;
          return code === '42P01' || code === 'PGRST205';
        };

        const clearedTables: string[] = [];

        const deleteAllById = async (tableName: string): Promise<void> => {
          const { error } = await supabase.from(tableName).delete().not('id', 'is', null);
          if (error) {
            if (isMissingTableErr(error)) return;
            throw error;
          }
          clearedTables.push(tableName);
        };

        // 1. Delete operational and student-linked tables in safe dependency order
        const operationalTables = [
          'portal_notifications',
          'push_subscriptions',
          'routine_logs',
          'attendance_records',
          'child_observations',
          'pickup_authorizations',
          'digital_consents',
          'portal_messages',
          'pedagogical_incidents',
          'lesson_plans',
          'financial_records',
          'financial_expenses',
          'announcements',
          'visit_appointments',
          'students'
        ];

        for (const tableName of operationalTables) {
          await deleteAllById(tableName);
        }

        if (scope === 'operational') {
          const { error: resetEnrolledErr } = await supabase
            .from('classrooms')
            .update({ enrolled: 0 })
            .not('id', 'is', null);
          if (resetEnrolledErr && !isMissingTableErr(resetEnrolledErr)) {
            throw resetEnrolledErr;
          }

          inMemoryRelMap.students = {};
          inMemoryPhoneMap.students = {};
          const existingRelStore = await loadRelationshipStore(supabase);
          const { error: upsertRelErr } = await supabase.from('portal_config').upsert(
            {
              key: GUARDIAN_REL_CONFIG_KEY,
              value: {
                students: {},
                users: existingRelStore.users
              }
            },
            { onConflict: 'key' }
          );
          if (upsertRelErr && !isMissingTableErr(upsertRelErr)) {
            throw upsertRelErr;
          }

          const { error: delPhonesErr } = await supabase
            .from('portal_config')
            .delete()
            .eq('key', GUARDIAN_PHONE_CONFIG_KEY);
          if (delPhonesErr && !isMissingTableErr(delPhonesErr)) {
            throw delPhonesErr;
          }
        } else if (scope === 'all_except_self') {
          await deleteAllById('classrooms');

          const { error: delUsersErr } = await supabase
            .from('portal_users')
            .delete()
            .neq('id', req.user!.id);
          if (delUsersErr) throw delUsersErr;
          clearedTables.push('portal_users (exceto utilizador atual)');

          const { error: delConfigErr } = await supabase
            .from('portal_config')
            .delete()
            .in('key', [
              GUARDIAN_REL_CONFIG_KEY,
              GUARDIAN_PHONE_CONFIG_KEY,
              DEFAULT_PORTAL_PASSWORD_CONFIG_KEY
            ]);
          if (delConfigErr && !isMissingTableErr(delConfigErr)) {
            throw delConfigErr;
          }
          clearedTables.push('portal_config');

          inMemoryRelMap.students = {};
          inMemoryRelMap.users = {};
          inMemoryPhoneMap.students = {};
          cachedDefaultPortalPassword = null;
        } else {
          // full_wipe
          await deleteAllById('classrooms');
          await deleteAllById('portal_users');

          const { error: delAllConfigErr } = await supabase
            .from('portal_config')
            .delete()
            .not('key', 'is', null);
          if (delAllConfigErr && !isMissingTableErr(delAllConfigErr)) {
            throw delAllConfigErr;
          }
          clearedTables.push('portal_config');

          inMemoryRelMap.students = {};
          inMemoryRelMap.users = {};
          inMemoryPhoneMap.students = {};
          cachedDefaultPortalPassword = null;
        }

        const { count: remainingUsersCount } = await supabase
          .from('portal_users')
          .select('id', { count: 'exact', head: true });

        res.json({
          ok: true,
          scope,
          clearedTables,
          remainingUsersCount: remainingUsersCount ?? 0,
          requiresRelogin: scope === 'full_wipe'
        });
      } catch (error) {
        sendDbError(res, error, 'Erro ao zerar o banco de dados no Supabase.');
      }
    }
  );

  return router;
}
