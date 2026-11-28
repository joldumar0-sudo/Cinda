import nodemailer, {type Transporter} from 'nodemailer';

let cachedTransporter: Transporter | null = null;
let cachedTransportSig = '';

export function isSmtpConfigured(): boolean {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  return Boolean(host && user && pass);
}

function getSmtpTransporter(): Transporter | null {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();

  if (!host || !user || !pass) {
    return null;
  }

  const sig = `${host}:${port}:${user}:${pass.slice(0, 4)}`;
  if (!cachedTransporter || cachedTransportSig !== sig) {
    cachedTransporter = nodemailer.createTransport({
      host,
      port: Number.isFinite(port) && port > 0 ? port : 587,
      secure: port === 465,
      auth: {user, pass},
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
    });
    cachedTransportSig = sig;
  }

  return cachedTransporter;
}

export interface SendMailResult {
  status: 'ENVIADO_SMTP' | 'SMTP_NAO_CONFIGURADO' | 'ERRO';
  errorMessage?: string | null;
}

export async function sendSmtpEmail(input: {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
}): Promise<SendMailResult> {
  const recipients = (Array.isArray(input.to) ? input.to : [input.to])
    .map((r) => r.trim())
    .filter(Boolean);

  if (recipients.length === 0) {
    return {
      status: 'ERRO',
      errorMessage: 'Nenhum destinatário válido indicado.',
    };
  }

  const transporter = getSmtpTransporter();
  if (!transporter) {
    return {
      status: 'SMTP_NAO_CONFIGURADO',
      errorMessage: 'Variáveis SMTP_HOST, SMTP_USER e SMTP_PASS não configuradas no servidor.',
    };
  }

  const from =
    process.env.BACKUP_ALERT_FROM?.trim() ||
    process.env.SMTP_USER?.trim() ||
    'MERCEARIA PRO POS <no-reply@merceariapos.local>';

  try {
    await transporter.sendMail({
      from,
      to: recipients.join(', '),
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    return {status: 'ENVIADO_SMTP', errorMessage: null};
  } catch (err: unknown) {
    return {
      status: 'ERRO',
      errorMessage: err instanceof Error ? err.message : 'Erro desconhecido ao enviar email SMTP.',
    };
  }
}
