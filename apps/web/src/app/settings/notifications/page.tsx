import type { Metadata } from 'next';
import Link from 'next/link';
import { getNotificationSettings, type NotificationSettings } from '../../../lib/api/notifications';
import { webCaller } from '../../../lib/session';
import { connectPhone, disconnectPhone, saveChoices } from './actions';
import { serverNames } from './words';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Notifications' };

/**
 * `/settings/notifications` — how the signed-in person is told that something needs them (ADR
 * 0040 decision 9, KF-SAS-RQ-274): urgent items on their phone right away, through an ntfy topic
 * they choose, and a daily email. Everything here is the person's own setting, changed by their
 * own act; nobody else, and no agent acting for them, can change it (KF-NOTIFY-001).
 *
 * What the deployment cannot do yet is said plainly rather than offered: a server without the
 * notifier's key cannot send to phones, and until its email relay is connected no daily email is
 * sent. The daily email goes at 07:00 (deploy/systemd/kf-notify-digest.timer); its time is the
 * host's, not yet the person's to choose.
 */
export default async function NotificationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const caller = await webCaller('/settings/notifications');
  const params = await searchParams;
  const done = typeof params['done'] === 'string' ? params['done'] : undefined;
  const refused = typeof params['refused'] === 'string' ? params['refused'] : undefined;
  let settings: NotificationSettings | undefined;
  try {
    settings = await getNotificationSettings(caller);
  } catch {
    settings = undefined;
  }
  return (
    <main className="kf-page kf-page-narrow">
      <h1 className="kf-title">Notifications</h1>
      <p className="kf-lede">
        How Knowledge Fabric tells you that something needs you: on your phone right away when it is
        urgent, and in one email a day. These are your own settings; nobody else can change them.
      </p>
      {done === undefined ? null : (
        <p role="status" className="kf-notice kf-outcome">
          {done}
        </p>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="kf-notice kf-outcome">
          {refused}
        </p>
      )}
      {settings === undefined ? (
        <p className="kf-status kf-status-warning" data-notifications="unavailable">
          Your settings could not be read just now. Try again in a minute; nothing has changed.
        </p>
      ) : (
        <NotificationSettingsView settings={settings} />
      )}
      <p className="kf-footnote">
        What reaches you is listed on <Link href="/needs-you">Needs you</Link>.
      </p>
    </main>
  );
}

function NotificationSettingsView({ settings }: { readonly settings: NotificationSettings }) {
  const servers = settings.pushServers;
  const example = `https://${serverNames(servers.slice(0, 1))}/`;
  return (
    <>
      <section aria-labelledby="phone" className="kf-notify-section" data-section="phone">
        <h2 id="phone">On your phone, right away</h2>
        {!settings.pushAvailable ? (
          <p data-phone="unavailable">
            This server is not set up to send to phones yet, so urgent items reach you in the daily
            email instead. Whoever runs this Knowledge Fabric can turn it on.
          </p>
        ) : (
          <>
            <p data-phone={settings.pushDestination ? 'connected' : 'none'}>
              {settings.pushDestination
                ? 'Your phone is connected. Urgent items are sent to it as soon as they arise.'
                : 'No phone is connected yet. Until one is, urgent items reach you in the daily email.'}
            </p>
            <details className="kf-notify-steps" open={!settings.pushDestination}>
              <summary>
                {settings.pushDestination ? 'Connect another phone' : 'How to connect your phone'}
              </summary>
              <ol>
                <li>
                  Install the free <strong>ntfy</strong> app from the App Store or Google Play.
                </li>
                <li>
                  In ntfy, tap <strong>+</strong> and subscribe to a new topic. Give it a long name
                  nobody could guess, at least 24 letters and digits: whoever knows the name can
                  read what is sent to it.
                </li>
                <li>
                  Copy the topic’s address, such as {example}
                  <em>your-long-topic-name</em>, and paste it here. A test notification is sent
                  first; your address is saved only once that test is accepted.
                </li>
              </ol>
              <form action={connectPhone} className="kf-notify-form">
                <label htmlFor="destination">Your ntfy address</label>
                <input
                  id="destination"
                  name="destination"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  className="kf-control"
                  placeholder={`${example}your-long-topic-name`}
                />
                <button type="submit" className="kf-button kf-button-primary">
                  Send a test and connect
                </button>
              </form>
            </details>
            {settings.pushDestination ? (
              <form action={disconnectPhone}>
                <button type="submit" className="kf-button kf-button-quiet">
                  Disconnect my phone
                </button>
              </form>
            ) : null}
          </>
        )}
      </section>

      <section aria-labelledby="email" className="kf-notify-section" data-section="email">
        <h2 id="email">By email, once a day</h2>
        {settings.email === 'connected' ? (
          <p data-email="connected">Each morning at 7:00, one email lists what needs you.</p>
        ) : (
          <p data-email="not_connected">
            Email is not connected on this server yet, so no daily email is sent for now. Your
            choice below is kept, and takes effect once email is connected.
          </p>
        )}
      </section>

      <form action={saveChoices} className="kf-notify-form" data-choices>
        <fieldset className="kf-notify-choices">
          <legend>Urgent items on my phone</legend>
          <label>
            <input
              type="radio"
              name="push"
              value="urgent"
              defaultChecked={settings.push === 'urgent'}
            />{' '}
            Send them right away
          </label>
          <label>
            <input type="radio" name="push" value="off" defaultChecked={settings.push === 'off'} />{' '}
            Do not send anything to my phone
          </label>
        </fieldset>
        <fieldset className="kf-notify-choices">
          <legend>The daily email</legend>
          <label>
            <input
              type="radio"
              name="digest"
              value="daily"
              defaultChecked={settings.digest === 'daily'}
            />{' '}
            Send it each morning
          </label>
          <label>
            <input
              type="radio"
              name="digest"
              value="off"
              defaultChecked={settings.digest === 'off'}
            />{' '}
            Do not email me
          </label>
        </fieldset>
        <button type="submit" className="kf-button kf-button-primary">
          Save my choices
        </button>
      </form>
    </>
  );
}
