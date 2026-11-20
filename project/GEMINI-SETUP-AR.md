# Zephyx — Gemini AI Phishing Overlay (Arabic instructions)

## الهدف
يدعم مزوّد AI Phishing القائم عبر Gemini's OpenAI-compatible endpoint. لا يغير أي ملف في الواجهة أو قاعدة البيانات، ولا يفعّل إرسال البريد تلقائيًا.

## قبل التركيب
- خذ نسخة احتياطية من `~/workspace/project`.
- لا تفعّل إرسال بريد حقيقي إلى المستوى المجاني من Gemini دون فهم سياسة البيانات والحصول على موافقة أصحاب البيانات.
- التحقق من مفتاح Gemini والمستوى المجاني أولًا بإجراء اختبار اصطناعي فقط.

## داخل Replit Secrets (Development، ثم Production عند النشر)
```
THREAT_ANALYSIS_PROVIDER=gemini
THREAT_ANALYSIS_API_URL=https://generativelanguage.googleapis.com/v1beta/openai/chat/completions
THREAT_ANALYSIS_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=<existing private value in Replit Secrets>
```
لا تحتاج إلى نسخ المفتاح إلى THREAT_ANALYSIS_API_KEY. عند اختيار `gemini` سيقرأ الخادم `GEMINI_API_KEY` فقط؛ حتى إذا بقي مفتاح OpenAI القديم في THREAT_ANALYSIS_API_KEY فلن يستخدمه Gemini.

## النتيجة المتحقّق منها حتى الآن
نفذ المستخدم طلبًا اصطناعيًا عبر Gemini native generateContent وأظهر HTTP 200، AI RESPONSE: OK باستخدام gemini-3.5-flash-lite. هذا **لا يثبت بعد** صلاحية endpoint التوافق مع OpenAI المستخدم في التطبيق ولا صحة JSON في تحليل التصيد، ويحتاج الاختبار قبل نشر الإنتاج.

## التركيب
من Shell في `~/workspace`، إذا رفعت الملف بصيغة ZIP إلى هذه الوجهة:
```
unzip -o Zephyx-Gemini-AI-Phishing-Overlay-Only.zip -d project
cd project
pnpm --dir artifacts/api-server exec vitest run src/modules/security/threat-analysis-provider.test.ts
pnpm run build
```
إذا رُفع الملف داخل مجلد باسمه، استخرج ملف ZIP أولًا إلى ~/workspace ثم طبق الأمر.

## الانتباه إلى التكلفة
النموذج gemini-3.5-flash-lite متوفر على مستوى مجاني في جدول Google الرسمي، لكن نجاح اختبار واحد لا يثبت أهلية مشروعك لجميع الاستخدامات. راجع Google AI Studio Rate Limits وحالة الفوترة.

## الخصوصية
هذا التعديل يحافظ على مسار redaction الحالي، ولا يبدل UI أو شرط موافقة المؤسسات، ولا يرسل أي بيانات عند تثبيته أو فحص unit tests. لكن redaction محدود: ينقل مقتطفات من نص البريد، العنوان، روابط، ونطاق المرسل إلى المزوّد عند تشغيل تحليل حقيقي. ومواصفة البرنامج الحالي تتجاوز موافقة المؤسسة عندما `organizationId=personal`؛ لذلك لا تفعّل استخدام البريد الحقيقي على حساب شخصي قبل تطبيق بوابة موافقة صريحة مناسبة ومراجعة سياسة الخصوصية. المستوى المجاني لدى Google قد يستخدم المحتوى لتحسين المنتجات. لا تضع أسرارًا في ملفات المصدر.

## كيف تتحقق من المجانية؟
افتح https://aistudio.google.com/rate-limit لعرض الحدود الفعلية وراجع صفحة الأسعار وحالة فوترة المشروع. النجاح في طلب API اصطناعي واحد لا يضمن أن جميع الطلبات مجانية؛ هذه مرتبطة بإعدادات مشروع Google.

## حدود هذا التعديل
يضيف دعم Gemini لمزوّد تحليل التصيّد الموجود فقط؛ لا يعدل بقية ميزات AI في Zephyx، ولا يختبر الخدمة الحقيقية نيابة عنك. قبل Republish افحص Secrets الخاصة بالإنتاج وفعّل الموافقة الإدارية اللازمة.
