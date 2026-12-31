import type { Locale } from './core';

const messages = {
  security: ['Security', 'Seguridad', 'Seguridad'],
  personal: ['My account', 'Mi cuenta', 'Account ko'],
  workspace: ['Workspace policy', 'Política del espacio', 'Patakaran'],
  refresh: ['Refresh', 'Actualizar', 'I-refresh'],
  fictional: [
    'Fictional demo · Changes last until reload. No provider is contacted.',
    'Demo ficticia · Los cambios duran hasta recargar. No se contacta a ningún proveedor.',
    'Kathang-isip na demo · Hanggang i-reload lang ang mga pagbabago. Walang kokontaking provider.',
  ],
  auth: ['Authenticator app', 'Aplicación de autenticación', 'Authenticator app'],
  protected: ['Two-step sign-in', 'Acceso en dos pasos', 'Dalawang hakbang sa pag-sign in'],
  setup: ['Set up authenticator', 'Configurar autenticador', 'I-set up ang authenticator'],
  optional: ['Optional', 'Opcional', 'Opsyonal'],
  verified: ['Verified', 'Verificado', 'Beripikado'],
  moreProtection: [
    'Use a six-digit code from an authenticator app each time you sign in.',
    'Usa un código de seis dígitos de una aplicación cada vez que inicies sesión.',
    'Gamitin ang anim na digit na code mula sa authenticator sa bawat pag-sign in.',
  ],
  protectedBody: [
    'Your authenticator protects this account across workspaces.',
    'Tu autenticador protege esta cuenta en todos los espacios.',
    'Protektado ng authenticator ang account mo sa lahat ng workspace.',
  ],
  session: ['This session', 'Esta sesión', 'Session na ito'],
  assurance: ['Assurance level', 'Nivel de garantía', 'Antas ng beripikasyon'],
  provider: ['Sign-in method', 'Método de acceso', 'Paraan ng pag-sign in'],
  standard: ['Standard sign-in', 'Acceso estándar', 'Karaniwang pag-sign in'],
  ssoName: ['Single sign-on', 'Inicio de sesión único', 'Single sign-on'],
  expires: ['Sign in again by', 'Renovar antes de', 'Mag-sign in ulit bago ang'],
  defaultLimit: ['Auth defaults', 'Valores de Auth', 'Default ng Auth'],
  devices: ['Signed-in devices', 'Dispositivos conectados', 'Mga naka-sign in na device'],
  deviceInfo: [
    'Only your account. Device labels are estimates. Times show the latest session update.',
    'Solo tu cuenta. Los dispositivos son aproximados. La hora indica la última actualización.',
    'Account mo lang. Tantiya ang mga pangalan ng device. Oras ng huling update ang ipinapakita.',
  ],
  recent: [
    'Showing the latest 50 sessions.',
    'Se muestran las 50 sesiones más recientes.',
    'Pinakabagong 50 session ang ipinapakita.',
  ],
  empty: ['No active devices to show.', 'No hay dispositivos activos.', 'Walang aktibong device.'],
  current: ['This device', 'Este dispositivo', 'Device na ito'],
  unknown: ['Other device', 'Otro dispositivo', 'Ibang device'],
  updated: ['Updated', 'Actualización', 'Na-update'],
  started: ['Signed in', 'Inicio de sesión', 'Nag-sign in'],
  others: ['Sign out other devices', 'Cerrar las demás sesiones', 'I-sign out ang ibang device'],
  local: ['Sign out here', 'Cerrar esta sesión', 'Mag-sign out dito'],
  confirmOthers: [
    'End every other session for this account across all workspaces? This device stays signed in.',
    '¿Cerrar todas las demás sesiones de esta cuenta en todos los espacios? Este dispositivo seguirá conectado.',
    'Tapusin ang lahat ng ibang session ng account sa lahat ng workspace? Mananatili kang naka-sign in dito.',
  ],
  confirmLocal: [
    'End this session for all workspaces on this device?',
    '¿Cerrar esta sesión para todos los espacios en este dispositivo?',
    'Tapusin ang session na ito sa lahat ng workspace sa device na ito?',
  ],
  ended: ['Other sessions signed out.', 'Se cerraron las demás sesiones.', 'Na-sign out na ang ibang session.'],
  confirm: ['Confirm', 'Confirmar', 'Kumpirmahin'],
  challenge: ['Verify your sign-in', 'Verifica tu acceso', 'Beripikahin ang pag-sign in'],
  verify: [
    'Verify with your authenticator to continue.',
    'Verifica con tu autenticador para continuar.',
    'Magberipika gamit ang authenticator para magpatuloy.',
  ],
  enrollRequired: [
    'Set up an authenticator to enter this workspace.',
    'Configura un autenticador para entrar en este espacio.',
    'Mag-set up ng authenticator para makapasok sa workspace na ito.',
  ],
  enterKey: [
    'In your authenticator, add a time-based account called NForce. Enter this setup key and then the current code.',
    'En tu autenticador, añade una cuenta por tiempo llamada NForce. Escribe esta clave y luego el código actual.',
    'Magdagdag ng time-based na account na NForce sa authenticator. Ilagay ang setup key at pagkatapos ang kasalukuyang code.',
  ],
  reveal: ['Show setup key', 'Mostrar clave', 'Ipakita ang setup key'],
  conceal: ['Hide setup key', 'Ocultar clave', 'Itago ang setup key'],
  secret: [
    'Keep this key private. It will disappear when you close this form.',
    'Guarda la clave en privado. Desaparecerá al cerrar este formulario.',
    'Ilihim ang key. Mawawala ito kapag isinara ang form.',
  ],
  credential: ['Six-digit code', 'Código de seis dígitos', 'Anim na digit na code'],
  submit: ['Verify code', 'Verificar código', 'Beripikahin ang code'],
  demoCode: [
    'Practice code · 123456. Never enter a real code.',
    'Código de práctica · 123456. No uses un código real.',
    'Practice code · 123456. Huwag gumamit ng totoong code.',
  ],
  simulate: ['Simulate sign-in', 'Simular inicio de sesión', 'Subukan ang pag-sign in'],
  simulateSSO: ['Simulate SSO', 'Simular SSO', 'Subukan ang SSO'],
  expired: [
    'This session ended. Sign in again to continue.',
    'La sesión terminó. Vuelve a iniciar sesión para continuar.',
    'Tapos na ang session. Mag-sign in ulit para magpatuloy.',
  ],
  sso: [
    'This workspace requires single sign-on. Sign out, then use your work email to find SSO.',
    'Este espacio requiere SSO. Cierra la sesión y usa tu correo de trabajo para buscar SSO.',
    'Kailangan ng SSO dito. Mag-sign out at gamitin ang email sa trabaho para makita ang SSO.',
  ],
  unavailable: [
    'Security could not be checked. Retry when connected.',
    'No se pudo comprobar la seguridad. Reintenta cuando tengas conexión.',
    'Hindi masuri ang seguridad. Subukan ulit kapag may koneksyon.',
  ],
  forbidden: [
    'Access changed or verification is required. Refresh and check your sign-in.',
    'Cambió el acceso o se requiere verificación. Actualiza y revisa tu sesión.',
    'Nagbago ang access o kailangan ng beripikasyon. I-refresh at suriin ang pag-sign in.',
  ],
  stale: [
    'Settings changed. Refresh and review the latest version.',
    'Cambió la configuración. Actualiza y revisa la última versión.',
    'Nagbago ang mga setting. I-refresh at suriin ang pinakabagong bersyon.',
  ],
  invalid: [
    'Check the policy and verified domain.',
    'Revisa la política y el dominio verificado.',
    'Suriin ang patakaran at beripikadong domain.',
  ],
  code: [
    'Code rejected. Try a fresh six-digit code.',
    'Código rechazado. Prueba un código nuevo de seis dígitos.',
    'Tinanggihan ang code. Subukan ang bagong anim na digit na code.',
  ],
  timeout: ['Setup expired. Start again.', 'La configuración caducó. Empieza de nuevo.', 'Nag-expire ang setup. Magsimula ulit.'],
  login: ['Continue with SSO', 'Continuar con SSO', 'Magpatuloy sa SSO'],
  loginHint: [
    'Enter your work email to find SSO.',
    'Usa tu correo laboral para buscar SSO.',
    'Ilagay ang email sa trabaho para mahanap ang SSO.',
  ],
  domainError: [
    'Workspace sign-in is unavailable. Check your email domain or retry.',
    'Acceso del espacio no disponible. Revisa el dominio o reintenta.',
    'Hindi magamit ang pag-sign in ng workspace. Suriin ang domain o subukan ulit.',
  ],
  ssoOnly: ['This workspace requires SSO.', 'Este espacio requiere SSO.', 'Kailangan ng SSO dito.'],
} as const;

const controls = {
  rules: ['Sign-in rules', 'Reglas de acceso', 'Mga tuntunin sa pag-sign in'],
  mfa: ['Require two steps for', 'Exigir dos pasos a', 'Kailangan ng dalawang hakbang para sa'],
  admins: ['Owners and org admins', 'Propietarios y administradores', 'Mga may-ari at admin'],
  all: ['Everyone', 'Todos', 'Lahat'],
  limit: ['Maximum session age', 'Duración máxima de sesión', 'Pinakamatagal na session'],
  hours8: ['8 hours', '8 horas', '8 oras'],
  hours24: ['24 hours', '24 horas', '24 oras'],
  hours168: ['7 days', '7 días', '7 araw'],
  off: ['Off', 'Desactivado', 'Naka-off'],
  required: ['Required', 'Obligatorio', 'Kinakailangan'],
  guidance: [
    'Enrolled accounts always need a code. Session limits start at sign-in, even if a token refreshes.',
    'Las cuentas con autenticador siempre requieren código. El límite empieza al iniciar sesión, aunque se renueve el token.',
    'Kailangan lagi ng code kapag may authenticator. Mula sa pag-sign in ang bilang ng oras kahit ma-refresh ang token.',
  ],
  enable: [
    'Only an owner verified with an authenticator can change this policy.',
    'Solo un propietario verificado con autenticador puede cambiar esta política.',
    'May-ari lang na beripikado sa authenticator ang puwedeng magbago nito.',
  ],
  domain: ['Verified domain', 'Dominio verificado', 'Beripikadong domain'],
  noDomain: [
    'No verified assignment. Ask the workspace operator to verify the exact domain before enabling branding or SSO.',
    'Sin dominio asignado. El operador debe verificar el dominio exacto antes de activar la marca o SSO.',
    'Walang beripikadong domain. Ipa-verify muna sa operator ang eksaktong domain bago i-on ang branding o SSO.',
  ],
  validUntil: ['Valid until', 'Válido hasta', 'May bisa hanggang'],
  branding: ['Show on the sign-in page', 'Mostrar en la página de acceso', 'Ipakita sa pag-sign in'],
  brandHint: [
    'Anyone who looks up the exact domain can see the approved name and color.',
    'Quien consulte el dominio exacto podrá ver el nombre y color aprobados.',
    'Makikita ang aprubadong pangalan at kulay ng sinumang maghanap sa eksaktong domain.',
  ],
  providerInfo: [
    'SSO uses a provider configured separately in Supabase Auth. Sign in with it before making SSO mandatory.',
    'SSO usa un proveedor configurado en Supabase Auth. Inicia sesión con él antes de exigir SSO.',
    'Hiwalay na ise-set up ang provider sa Supabase Auth. Mag-sign in muna gamit ito bago gawing kailangan ang SSO.',
  ],
  noProvider: ['No SSO provider assigned.', 'Sin proveedor SSO asignado.', 'Walang nakatalagang provider ng SSO.'],
  demoProvider: [
    'Fictional provider. Simulate SSO on My account before requiring it.',
    'Proveedor ficticio. Simula SSO en Mi cuenta antes de exigirlo.',
    'Kathang-isip ang provider. Subukan muna ang SSO sa Account ko bago ito gawing kailangan.',
  ],
  changes: ['Recent changes', 'Cambios recientes', 'Mga huling pagbabago'],
  noChanges: ['No saved changes yet.', 'Aún no se guardaron cambios.', 'Wala pang nai-save na pagbabago.'],
  save: ['Review changes', 'Revisar cambios', 'Suriin ang pagbabago'],
  apply: ['Apply policy', 'Aplicar política', 'Ilapat ang patakaran'],
  impact: [
    'This applies to existing sessions too. Members may need to sign in again or set up an authenticator.',
    'También afecta a sesiones abiertas. Los miembros podrían tener que volver a iniciar sesión o configurar un autenticador.',
    'Kasama ang mga kasalukuyang session. Maaaring kailanganin ang bagong pag-sign in o pag-set up ng authenticator.',
  ],
  risk: [
    'Require SSO only after every member has a working account with this provider. An expired domain will block access.',
    'Exige SSO solo si todos tienen una cuenta activa con el proveedor. Un dominio caducado bloqueará el acceso.',
    'Gawing kailangan lang ang SSO kung may gumaganang account ang lahat sa provider. Mawawala ang access kapag nag-expire ang domain.',
  ],
  saved: ['Security policy saved.', 'Política de seguridad guardada.', 'Nai-save ang patakaran sa seguridad.'],
  publicBrand: ['Public branding', 'Marca pública', 'Pampublikong branding'],
  enabled: ['On', 'Activado', 'Naka-on'],
} as const;

const labels = { ...messages, ...controls };
export type IdentityLabel = keyof typeof labels;
export function identityText(locale: Locale) {
  return (key: IdentityLabel): string => labels[key][locale === 'es' ? 1 : locale === 'fil' ? 2 : 0];
}
export function identityTime(iso: string, tag: string) {
  return new Intl.DateTimeFormat(tag, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}
