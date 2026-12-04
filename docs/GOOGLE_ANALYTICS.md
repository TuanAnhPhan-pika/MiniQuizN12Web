# Google Analytics 4

Production stream: `G-TH6P29LC29` (public measurement ID, not a secret).
Only `https://miniquizn12web.ai.studio` enables collection. Local tests and previews do not send data.
All eight HTML pages load `public/js/analytics.js` once, asynchronously loading Google's tag.
Do not install a second GA4 tag or GTM container for the same stream; that can duplicate measurements.

## Stream settings before deployment

In Analytics → Admin → Data streams → MiniQuizN12Web, turn **Enhanced measurement OFF**.
This app sends one explicit `page_view` per page load, with URL queries/fragments removed.
Automatic site-search, form, outbound-link and history events are unnecessary here and may collect room/player information.
Do not enable Google Signals or user-provided data collection for this setup.
The code disables Google Signals and advertising personalization.

## Events

| Event | Trigger |
| --- | --- |
| `page_view` | Each production page load |
| `exam_saved` | Successful server save, once per exam per browser tab session |
| `room_created` | Successful room creation |
| `room_joined` | Successful student join, once per PIN/player per tab session |
| `quiz_completed` | Successful history submission, once per game session per tab |

Custom events send only the event name. Deduplication keys stay in sessionStorage, never in Analytics.
No usernames, nicknames, PINs, exam/question text, answers or scores are attached.
Referrers are reduced to their origin. Analytics uses its own browser identifiers; these counts are not authoritative database totals.
Ad blockers, disabled JavaScript, clearing storage and multiple devices can affect counts.

## Verify after deployment

1. Confirm Enhanced measurement is off, then deploy.
2. Open the production site without an ad blocker; check Analytics Realtime/DebugView and browser Network for GA collection requests.
3. Create/save a test exam, create/join a room and finish a game.
4. Check event names above. Inspect collection payloads: page location must exclude `?pin=`, `nick`, tokens and URL fragments.
5. Reload a completed game: a page view is expected, a second `quiz_completed` in the same tab session is not.

Local checks: `node --test "Test Suite/frontend/analytics.test.cjs"`.
Local checks do not send events to Google and do not prove that the property has received live traffic.
