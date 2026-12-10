/**
 * Options des cookies de session : `Secure` dès que le QG est servi en HTTPS (DASHBOARD_URL), jamais en HTTP local
 * (Safari refuse les cookies Secure sur http://localhost). Module pur, sans import serveur : utilisable depuis le proxy.
 */
export function sessionCookieOptions(dashboardUrl: string | undefined): { secure: boolean } {
  return { secure: (dashboardUrl ?? "").trim().toLowerCase().startsWith("https://") };
}
