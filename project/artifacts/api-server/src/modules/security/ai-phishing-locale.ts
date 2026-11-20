/** Locale-safe text for AI phishing. No network access; do not pass untrusted locale into prompts. */
export const THREAT_LOCALE_NAMES = {
  "en": "English",
  "ar": "Arabic (العربية)",
  "es": "Spanish (Español)",
  "fr": "French (Français)",
  "de": "German (Deutsch)",
  "pt": "Portuguese (Português)",
  "it": "Italian (Italiano)",
  "tr": "Turkish (Türkçe)",
  "ru": "Russian (Русский)",
  "zh-CN": "Simplified Chinese (简体中文)",
  "ja": "Japanese (日本語)",
  "ko": "Korean (한국어)",
  "hi": "Hindi (हिन्दी)",
  "id": "Indonesian (Bahasa Indonesia)",
  "ur": "Urdu (اردو)"
} as const;
export type ThreatLocale = keyof typeof THREAT_LOCALE_NAMES;

export function normalizeThreatLocale(value?: string | null): ThreatLocale {
  const normalized = (value ?? "").trim().replace(/_/g, "-");
  if (normalized.toLowerCase() === "zh-cn" || normalized.toLowerCase() === "zh-hans") return "zh-CN";
  const base = normalized.split("-")[0]?.toLowerCase();
  return base && Object.prototype.hasOwnProperty.call(THREAT_LOCALE_NAMES, base) ? base as ThreatLocale : "en";
}

const SAFE_ACTIONS: Record<ThreatLocale, readonly [string, string, string]> = {
  "en": [
    "You may continue, but verify unexpected requests through an independent trusted channel.",
    "Check the sender and links independently before taking action.",
    "Do not open links, share passwords, or send money. Verify through an official channel."
  ],
  "ar": [
    "يمكنك المتابعة، لكن تحقّق من الطلبات غير المتوقعة عبر قناة موثوقة ومستقلة.",
    "تحقّق من المرسل والروابط عبر قناة موثوقة قبل اتخاذ أي إجراء.",
    "لا تفتح الروابط ولا تشارك كلمات المرور ولا ترسل أموالًا. تحقّق عبر قناة رسمية."
  ],
  "es": [
    "Puedes continuar, pero verifica las solicitudes inesperadas por un canal fiable e independiente.",
    "Verifica el remitente y los enlaces por un canal fiable antes de actuar.",
    "No abras enlaces, compartas contraseñas ni envíes dinero. Verifica por un canal oficial."
  ],
  "fr": [
    "Vous pouvez continuer, mais vérifiez toute demande inattendue par un canal fiable et indépendant.",
    "Vérifiez l’expéditeur et les liens par un canal fiable avant d’agir.",
    "N’ouvrez pas de liens, ne communiquez pas de mots de passe et n’envoyez pas d’argent. Vérifiez par un canal officiel."
  ],
  "de": [
    "Sie können fortfahren, sollten unerwartete Anfragen aber über einen unabhängigen, vertrauenswürdigen Kanal prüfen.",
    "Prüfen Sie Absender und Links über einen vertrauenswürdigen Kanal, bevor Sie handeln.",
    "Öffnen Sie keine Links, geben Sie keine Passwörter weiter und senden Sie kein Geld. Prüfen Sie über einen offiziellen Kanal."
  ],
  "pt": [
    "Pode continuar, mas confirme pedidos inesperados através de um canal independente e fiável.",
    "Verifique o remetente e as ligações por um canal fiável antes de agir.",
    "Não abra ligações, partilhe palavras-passe ou envie dinheiro. Confirme por um canal oficial."
  ],
  "it": [
    "Puoi procedere, ma verifica le richieste inattese tramite un canale affidabile e indipendente.",
    "Verifica il mittente e i link tramite un canale affidabile prima di agire.",
    "Non aprire link, condividere password o inviare denaro. Verifica tramite un canale ufficiale."
  ],
  "tr": [
    "Devam edebilirsiniz ancak beklenmeyen talepleri bağımsız ve güvenilir bir kanaldan doğrulayın.",
    "İşlem yapmadan önce göndereni ve bağlantıları güvenilir bir kanaldan doğrulayın.",
    "Bağlantıları açmayın, şifre paylaşmayın veya para göndermeyin. Resmî bir kanaldan doğrulayın."
  ],
  "ru": [
    "Вы можете продолжить, но проверяйте неожиданные запросы через независимый доверенный канал.",
    "Проверьте отправителя и ссылки через доверенный канал, прежде чем действовать.",
    "Не открывайте ссылки, не сообщайте пароли и не отправляйте деньги. Проверьте информацию через официальный канал."
  ],
  "zh-CN": [
    "可以继续，但请通过独立可靠的渠道核实意外请求。",
    "采取行动前，请通过可靠渠道独立核实发件人和链接。",
    "不要打开链接、泄露密码或转账。请通过官方渠道核实。"
  ],
  "ja": [
    "続行できますが、予期しない要求は別の信頼できる手段で確認してください。",
    "操作する前に、送信者とリンクを信頼できる別の手段で確認してください。",
    "リンクを開かず、パスワードを共有せず、送金しないでください。公式窓口で確認してください。"
  ],
  "ko": [
    "계속 진행할 수 있지만 예상치 못한 요청은 별도의 신뢰할 수 있는 경로로 확인하세요.",
    "조치를 취하기 전에 발신자와 링크를 신뢰할 수 있는 별도 경로로 확인하세요.",
    "링크를 열거나 비밀번호를 공유하거나 송금하지 마세요. 공식 채널에서 확인하세요."
  ],
  "hi": [
    "आप आगे बढ़ सकते हैं, लेकिन अनपेक्षित अनुरोधों की पुष्टि अलग विश्वसनीय माध्यम से करें।",
    "कार्रवाई से पहले प्रेषक और लिंक की पुष्टि विश्वसनीय स्वतंत्र माध्यम से करें।",
    "लिंक न खोलें, पासवर्ड साझा न करें और पैसे न भेजें। आधिकारिक माध्यम से पुष्टि करें।"
  ],
  "id": [
    "Anda dapat melanjutkan, tetapi verifikasi permintaan tak terduga melalui saluran tepercaya yang independen.",
    "Periksa pengirim dan tautan melalui saluran tepercaya sebelum bertindak.",
    "Jangan buka tautan, bagikan kata sandi, atau kirim uang. Verifikasi melalui saluran resmi."
  ],
  "ur": [
    "آپ آگے بڑھ سکتے ہیں، لیکن غیر متوقع درخواستوں کی تصدیق الگ قابلِ اعتماد ذریعے سے کریں۔",
    "کسی اقدام سے پہلے بھیجنے والے اور روابط کی تصدیق معتبر ذریعے سے کریں۔",
    "روابط نہ کھولیں، پاس ورڈ نہ بتائیں اور رقم نہ بھیجیں۔ سرکاری ذریعے سے تصدیق کریں۔"
  ]
};

export function localizedSafeAction(locale: string | null | undefined, verdict: "safe" | "suspicious" | "dangerous" | "blocked"): string {
  const actions = SAFE_ACTIONS[normalizeThreatLocale(locale)];
  return actions[verdict === "safe" ? 0 : verdict === "suspicious" ? 1 : 2];
}
