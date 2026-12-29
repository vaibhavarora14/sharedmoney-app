import { APP_VERSION } from "../constants/version";
import { postWhatsAppOtpRequest } from "./whatsappOtpRequest";

export {
  isWhatsAppOtpErrorCode,
  parseRetryAfterSeconds,
  parseWhatsAppOtpFailure,
  resolveWhatsAppOtpErrorCode,
  WHATSAPP_OTP_ERROR_CODES,
  WhatsAppOtpApiError,
} from "./whatsappOtpApiError";
export type {
  WhatsAppOtpErrorBody,
  WhatsAppOtpErrorCode,
} from "./whatsappOtpApiError";

const API_URL = process.env.EXPO_PUBLIC_API_URL;

export interface WhatsAppOtpSendResult {
  sent: boolean;
  delivery: "text" | "template";
  expires_in: number;
  resend_after: number;
}

export interface WhatsAppOtpSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
}

export interface WhatsAppOtpVerifyResult {
  verified: boolean;
  session: WhatsAppOtpSession;
  user: {
    id: string;
    phone: string | null;
    email: string | null;
  };
}

function postWhatsAppOtp(body: Record<string, unknown>): Promise<unknown> {
  return postWhatsAppOtpRequest({
    apiUrl: API_URL,
    appVersion: APP_VERSION,
    isDevelopment: __DEV__,
    body,
  });
}

export async function sendWhatsAppOtp(phoneE164: string): Promise<WhatsAppOtpSendResult> {
  return (await postWhatsAppOtp({
    action: "send",
    phone: phoneE164,
  })) as WhatsAppOtpSendResult;
}

export async function verifyWhatsAppOtp(
  phoneE164: string,
  code: string,
): Promise<WhatsAppOtpVerifyResult> {
  return (await postWhatsAppOtp({
    action: "verify",
    phone: phoneE164,
    code,
  })) as WhatsAppOtpVerifyResult;
}
