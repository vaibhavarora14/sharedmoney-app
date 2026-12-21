/**
 * Finds or creates the account for a verified WhatsApp sign-in.
 *
 * The existing account is found through `findUserId`, which the handler wires
 * to findUserIdByPhone (user-lookup.ts): it matches only an account's
 * confirmed sign-in number, never a number saved only on the profile. When no
 * account has this confirmed number, a new phone account is created with the
 * number confirmed.
 *
 * Moved out of whatsapp-otp/index.ts unchanged so it can be tested with stubs.
 */
import { log } from './logger.ts';
import { phonePlaceholderEmail } from './whatsapp-otp.ts';

export type FindUserIdByPhone = (phone: string) => Promise<string | null>;

type AdminError = { message: string } | null;

/**
 * Minimal admin client surface so Deno tests at the repo root do not need
 * `jsr:@supabase/supabase-js` (see user-profiles.ts). The service-role
 * SupabaseClient satisfies it, with U = User.
 */
export interface PhoneAccountAdmin<U extends { id: string }> {
  auth: {
    admin: {
      getUserById(id: string): PromiseLike<{ data: { user: U | null }; error: AdminError }>;
      createUser(attributes: {
        email?: string;
        phone?: string;
        email_confirm?: boolean;
        phone_confirm?: boolean;
        user_metadata?: object;
        app_metadata?: object;
      }): PromiseLike<{ data: { user: U | null }; error: AdminError }>;
    };
  };
  from(table: string): {
    upsert(
      values: Record<string, unknown>,
      options?: { onConflict?: string },
    ): PromiseLike<{ error: AdminError }>;
  };
}

export async function ensureUserForPhone<U extends { id: string }>(
  admin: PhoneAccountAdmin<U>,
  phone: string,
  findUserId: FindUserIdByPhone,
): Promise<U> {
  const existingId = await findUserId(phone);
  if (existingId) {
    const { data, error } = await admin.auth.admin.getUserById(existingId);
    if (error || !data.user) {
      throw new Error(error?.message || 'Failed to load existing user');
    }
    return data.user;
  }

  const email = phonePlaceholderEmail(phone);
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    phone,
    email_confirm: true,
    phone_confirm: true,
    user_metadata: {
      phone_login: true,
      auth_channel: 'whatsapp_otp',
    },
    app_metadata: {
      provider: 'whatsapp_otp',
      providers: ['whatsapp_otp'],
    },
  });

  if (createError || !created.user) {
    // Race: another request created the user — try phone lookup again.
    const racedId = await findUserId(phone);
    if (racedId) {
      const { data, error } = await admin.auth.admin.getUserById(racedId);
      if (error || !data.user) {
        throw new Error(createError?.message || 'Failed to create user');
      }
      return data.user;
    }
    throw new Error(createError?.message || 'Failed to create user');
  }

  const { error: profileError } = await admin.from('profiles').upsert({
    id: created.user.id,
    phone,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' });

  if (profileError) {
    log.error('Failed to set profile phone after WhatsApp OTP signup', 'whatsapp-otp', {
      error: profileError.message,
    });
  }

  return created.user;
}
