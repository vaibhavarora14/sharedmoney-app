import { schedulePostHogCapture } from './posthog-error-reporting.ts';

export interface MonthlyReminderRunResult {
  periodKey: string;
  status: 'completed' | 'failed';
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
}

/**
 * Tell PostHog how a real monthly email run ended. Two PostHog alerts read this
 * event: one for failed emails, one for a run that never reported.
 *
 * Counts only: no names, emails, user ids, amounts or error text. Never throws
 * and never delays the job. Without POSTHOG_PROJECT_TOKEN nothing is sent.
 */
export function reportMonthlyReminderRun(result: MonthlyReminderRunResult): void {
  try {
    const projectToken = Deno.env.get('POSTHOG_PROJECT_TOKEN')?.trim();
    if (!projectToken) return;

    schedulePostHogCapture({
      api_key: projectToken,
      distinct_id: 'monthly-reminders-job',
      event: 'monthly_reminder_run_finished',
      properties: {
        period_key: result.periodKey,
        status: result.status,
        recipient_count: result.recipientCount,
        sent_count: result.sentCount,
        failed_count: result.failedCount,
        skipped_count: result.skippedCount,
        // The job is not a person, so don't create a profile for it.
        $process_person_profile: false,
        $lib: 'sharedmoney-edge',
      },
    }, 'posthog-monthly-reminder-run');
  } catch {
    // Reporting must never affect the emails.
  }
}
