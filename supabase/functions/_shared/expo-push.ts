import { log } from './logger.ts';

export interface ExpoPushMessage {
  title: string;
  body: string;
  data: Record<string, string | number>;
}

/**
 * Sends one message to each Expo push token. Returns false when Expo rejects
 * the request or the request fails. PUSH_PROVIDER=console (or local) only logs.
 */
export async function sendExpoPush(
  tokens: string[],
  push: ExpoPushMessage,
  context: string,
): Promise<boolean> {
  if (tokens.length === 0) return true;

  const provider = Deno.env.get('PUSH_PROVIDER')?.toLowerCase();
  if (provider === 'console' || provider === 'local') {
    log.info('Console push', context, {
      tokens: tokens.length,
      title: push.title,
      body: push.body,
    });
    return true;
  }

  try {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    };
    const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN');
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

    const response = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(tokens.map((to) => ({
        to,
        title: push.title,
        body: push.body,
        sound: 'default',
        data: push.data,
      }))),
    });
    if (!response.ok) {
      const text = await response.text();
      log.error('Expo push failed', context, {
        status: response.status,
        error: text.slice(0, 500),
      });
      return false;
    }
    return true;
  } catch (error) {
    log.error('Expo push threw', context, {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
