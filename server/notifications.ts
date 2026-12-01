import crypto from 'node:crypto';
import type { Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import * as webpushModule from 'web-push';

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ?? webpushModule;

export type InvoiceNotificationEventType =
  | 'invoice_created'
  | 'invoice_status_changed'
  | 'invoice_certified'
  | 'invoice_canceled';

export interface PortalNotificationRecord {
  id: string;
  user_id: string | null;
  student_id: string | null;
  financial_record_id: string | null;
  event_type: InvoiceNotificationEventType;
  title: string;
  body: string;
  invoice_number: string | null;
  invoice_status: string | null;
  amount: number | null;
  read: boolean;
  created_at: string;
}

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
  subject: string;
}

let cachedVapidKeys: VapidKeyPair | null = null;

// Active SSE subscribers grouped by userId
const sseSubscribers = new Map<string, Set<Response>>();

function writeSseEvent(res: Response, eventName: string, data: unknown, id?: string): void {
  try {
    if (res.writableEnded || res.destroyed) return;
    if (id) {
      res.write(`id: ${id}\n`);
    }
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore closed socket writes
  }
}

export function subscribeNotificationStream(userId: string, res: Response): () => void {
  let set = sseSubscribers.get(userId);
  if (!set) {
    set = new Set();
    sseSubscribers.set(userId, set);
  }
  set.add(res);

  const heartbeat = setInterval(() => {
    try {
      if (res.writableEnded || res.destroyed) {
        clearInterval(heartbeat);
        return;
      }
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 20000);

  return () => {
    clearInterval(heartbeat);
    const currentSet = sseSubscribers.get(userId);
    if (currentSet) {
      currentSet.delete(res);
      if (currentSet.size === 0) {
        sseSubscribers.delete(userId);
      }
    }
  };
}

export function broadcastSseToUser(userId: string, notification: PortalNotificationRecord): void {
  const targets = sseSubscribers.get(userId);
  if (!targets || targets.size === 0) return;

  for (const res of Array.from(targets)) {
    if (res.writableEnded || res.destroyed) {
      targets.delete(res);
      continue;
    }
    writeSseEvent(res, 'invoice_notification', notification, notification.id);
  }
}

export async function getVapidKeys(supabase?: SupabaseClient): Promise<VapidKeyPair> {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:secretaria@mayelin.ao';

  if (envPublic && envPrivate) {
    cachedVapidKeys = { publicKey: envPublic, privateKey: envPrivate, subject };
    webpush.setVapidDetails(subject, envPublic, envPrivate);
    return cachedVapidKeys;
  }

  if (cachedVapidKeys) {
    webpush.setVapidDetails(cachedVapidKeys.subject, cachedVapidKeys.publicKey, cachedVapidKeys.privateKey);
    return cachedVapidKeys;
  }

  if (supabase) {
    try {
      const { data: cfg, error } = await supabase
        .from('portal_config')
        .select('value')
        .eq('key', 'web_push_vapid')
        .maybeSingle();

      const stored = cfg?.value as { publicKey?: string; privateKey?: string } | null;
      if (!error && stored?.publicKey && stored?.privateKey) {
        cachedVapidKeys = {
          publicKey: stored.publicKey,
          privateKey: stored.privateKey,
          subject
        };
        webpush.setVapidDetails(subject, cachedVapidKeys.publicKey, cachedVapidKeys.privateKey);
        return cachedVapidKeys;
      }
    } catch {
      // portal_config may not exist yet; generate ephemeral/persistent below
    }
  }

  const generated = webpush.generateVAPIDKeys();
  cachedVapidKeys = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject
  };

  if (supabase) {
    try {
      await supabase.from('portal_config').upsert(
        {
          key: 'web_push_vapid',
          value: {
            publicKey: generated.publicKey,
            privateKey: generated.privateKey
          },
          updated_at: new Date().toISOString()
        },
        { onConflict: 'key' }
      );
    } catch {
      // Ignore if portal_config table hasn't been created yet
    }
  }

  webpush.setVapidDetails(subject, cachedVapidKeys.publicKey, cachedVapidKeys.privateKey);
  return cachedVapidKeys;
}

export interface VapidConfigStatusResult {
  storedInDb: boolean;
  created: boolean;
  publicKey: string | null;
  updatedAt: string | null;
  envConfigured: boolean;
  schemaMissing?: boolean;
}

export async function ensureVapidKeysInDb(
  supabase: SupabaseClient,
  options: { rotate?: boolean } = {}
): Promise<VapidConfigStatusResult> {
  const rotate = Boolean(options.rotate);
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  const envConfigured = Boolean(envPublic && envPrivate);
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:secretaria@mayelin.ao';

  if (!rotate) {
    const { data: existing, error: fetchError } = await supabase
      .from('portal_config')
      .select('value, updated_at')
      .eq('key', 'web_push_vapid')
      .maybeSingle();

    if (fetchError) {
      const code = (fetchError as { code?: string }).code;
      if (code === '42P01' || code === 'PGRST205') {
        return {
          storedInDb: false,
          created: false,
          publicKey: envConfigured ? envPublic! : null,
          updatedAt: null,
          envConfigured,
          schemaMissing: true
        };
      }
      throw fetchError;
    }

    const stored = existing?.value as { publicKey?: string; privateKey?: string } | null;
    if (stored?.publicKey && stored?.privateKey) {
      if (!envConfigured) {
        cachedVapidKeys = {
          publicKey: stored.publicKey,
          privateKey: stored.privateKey,
          subject
        };
        webpush.setVapidDetails(subject, stored.publicKey, stored.privateKey);
      }
      return {
        storedInDb: true,
        created: false,
        publicKey: stored.publicKey,
        updatedAt: (existing?.updated_at as string | null) ?? null,
        envConfigured
      };
    }
  }

  const generated = webpush.generateVAPIDKeys();
  const nowIso = new Date().toISOString();

  const { data: saved, error: upsertError } = await supabase
    .from('portal_config')
    .upsert(
      {
        key: 'web_push_vapid',
        value: {
          publicKey: generated.publicKey,
          privateKey: generated.privateKey
        },
        updated_at: nowIso
      },
      { onConflict: 'key' }
    )
    .select('updated_at')
    .single();

  if (upsertError) {
    throw upsertError;
  }

  if (!envConfigured) {
    cachedVapidKeys = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject
    };
    webpush.setVapidDetails(subject, generated.publicKey, generated.privateKey);
  }

  return {
    storedInDb: true,
    created: true,
    publicKey: generated.publicKey,
    updatedAt: (saved?.updated_at as string | null) ?? nowIso,
    envConfigured
  };
}

interface FinancialRecordLike {
  id: string;
  student_id?: string | null;
  guardian_user_id?: string | null;
  student_name?: string | null;
  guardian_name?: string | null;
  nif?: string | null;
  description?: string | null;
  amount?: number | null;
  status?: string | null;
  invoice_number?: string | null;
  factplus_reference?: string | null;
  factplus_status?: string | null;
}

async function resolveTargetGuardianUserIds(
  supabase: SupabaseClient,
  record: FinancialRecordLike
): Promise<string[]> {
  const userIds = new Set<string>();

  if (record.guardian_user_id && typeof record.guardian_user_id === 'string') {
    userIds.add(record.guardian_user_id);
  }

  if (userIds.size === 0 && record.student_id) {
    try {
      const { data: student } = await supabase
        .from('students')
        .select('guardian_user_id')
        .eq('id', record.student_id)
        .maybeSingle();
      if (student?.guardian_user_id) {
        userIds.add(student.guardian_user_id);
      }
    } catch {
      // Ignore lookup failures
    }
  }

  if (userIds.size === 0 && record.student_name) {
    try {
      const { data: students } = await supabase
        .from('students')
        .select('guardian_user_id')
        .ilike('name', record.student_name.trim())
        .limit(5);
      for (const st of students ?? []) {
        if (st.guardian_user_id) userIds.add(st.guardian_user_id);
      }
    } catch {
      // Ignore
    }
  }

  if (userIds.size === 0 && record.nif && record.nif.trim() !== '999999999') {
    try {
      const { data: users } = await supabase
        .from('portal_users')
        .select('id')
        .eq('nif', record.nif.trim())
        .eq('role', 'pais')
        .limit(5);
      for (const u of users ?? []) {
        if (u.id) userIds.add(u.id);
      }
    } catch {
      // Ignore
    }
  }

  return Array.from(userIds);
}

export async function dispatchGuardianInvoiceNotification(params: {
  supabase: SupabaseClient;
  record: FinancialRecordLike;
  eventType: InvoiceNotificationEventType;
  title: string;
  body: string;
}): Promise<void> {
  const { supabase, record, eventType, title, body } = params;

  try {
    const targetUserIds = await resolveTargetGuardianUserIds(supabase, record);
    if (targetUserIds.length === 0) return;

    const invoiceStatusLabel = record.factplus_status?.toLowerCase().includes('anulada')
      ? record.factplus_status
      : record.status || 'Pendente';

    for (const userId of targetUserIds) {
      let savedNotification: PortalNotificationRecord = {
        id: crypto.randomUUID(),
        user_id: userId,
        student_id: record.student_id || null,
        financial_record_id: record.id,
        event_type: eventType,
        title,
        body,
        invoice_number: record.invoice_number || null,
        invoice_status: invoiceStatusLabel || null,
        amount: Number.isFinite(Number(record.amount)) ? Number(record.amount) : null,
        read: false,
        created_at: new Date().toISOString()
      };

      try {
        const { data: inserted, error: insertErr } = await supabase
          .from('portal_notifications')
          .insert({
            user_id: userId,
            student_id: record.student_id || null,
            financial_record_id: record.id,
            event_type: eventType,
            title,
            body,
            invoice_number: record.invoice_number || null,
            invoice_status: invoiceStatusLabel || null,
            amount: Number.isFinite(Number(record.amount)) ? Number(record.amount) : null,
            read: false
          })
          .select('*')
          .single();

        if (!insertErr && inserted) {
          savedNotification = inserted as PortalNotificationRecord;
        }
      } catch {
        // Fallback to in-memory notification payload if portal_notifications table hasn't been created yet
      }

      // 1. Real-time SSE push to active connected guardian sessions
      broadcastSseToUser(userId, savedNotification);

      // 2. Web Push delivery to subscribed devices/browsers
      try {
        const { data: subscriptions, error: subErr } = await supabase
          .from('push_subscriptions')
          .select('id, endpoint, p256dh, auth')
          .eq('user_id', userId);

        if (!subErr && subscriptions && subscriptions.length > 0) {
          await getVapidKeys(supabase);
          const pushPayload = JSON.stringify({
            id: savedNotification.id,
            title,
            body,
            tag: savedNotification.id,
            url: '/',
            financialRecordId: record.id,
            invoiceNumber: record.invoice_number || null,
            eventType
          });

          await Promise.allSettled(
            subscriptions.map(async (sub) => {
              try {
                await webpush.sendNotification(
                  {
                    endpoint: sub.endpoint,
                    keys: {
                      p256dh: sub.p256dh,
                      auth: sub.auth
                    }
                  },
                  pushPayload
                );
              } catch (pushErr: unknown) {
                const statusCode = (pushErr as { statusCode?: number })?.statusCode;
                if (statusCode === 404 || statusCode === 410) {
                  await supabase.from('push_subscriptions').delete().eq('id', sub.id);
                }
              }
            })
          );
        }
      } catch {
        // Gracefully ignore missing push_subscriptions table or transport failure
      }
    }
  } catch (err) {
    console.error('Notification dispatch error:', err);
  }
}
