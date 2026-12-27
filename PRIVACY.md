# Privacy and Data Handling

This document describes behavior visible in the repository source. It is not a
claim of compliance with any particular privacy law. Hosting, authentication
services, and applications added by a deployment can introduce additional
processing that this repository does not control.

## Data handled by the browser application

- The virtual file system persists storage tiers in the browser's `localStorage`.
- The lock screen stores the last successfully authenticated username in
  `localStorage`; failed-login throttling state is kept in `sessionStorage`.
- In production, authentication requires an HTTPS `AUTH_ENDPOINT` in
  `public/auth.config.json`. The entered credentials are sent to that endpoint,
  which must validate them and return a non-empty `userkey`.
- The development server provides a separate loopback-only HTTP test endpoint
  when no auth configuration exists. Its temporary password is displayed in
  the server terminal and changes when the server restarts. It is not included
  in the production build.
- Applications may make network requests through the host API subject to their
  permissions and the configured network allowlist.
- System monitoring data is maintained in memory by the running browser
  application.

Browser storage can be cleared by the user through browser controls. The
retention and processing of requests by the hosting provider, configured
authentication endpoint, and application network destinations are governed by
those services and the deployment's own policies.

## Deployment responsibilities

Before deploying SentryOS, configure an authentication endpoint, document the
deployment's data flows and retention practices, and review the permissions and
network destinations of installed applications.
