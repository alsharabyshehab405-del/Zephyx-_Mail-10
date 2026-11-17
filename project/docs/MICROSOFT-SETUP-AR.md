# ربط Microsoft / Outlook — تحديث 18 نوفمبر 2026

تمت إضافة الربط إلى المشروع، لكنه لا يتصل بحسابك الحقيقي حتى تضيف بيانات تسجيل التطبيق في Replit وتعيد النشر.
هذا ربط صندوق بريد داخل حساب Zephyx الموجود، وليس تسجيل دخول إلى Zephyx باستخدام Microsoft.

## الوظائف المتاحة

- زر «ربط حساب Microsoft» في الإعدادات بالعربية والإنجليزية.
- مسار الرجوع `/api/auth/microsoft/callback`.
- Authorization Code مع PKCE وحالة مشفرة مربوطة بمتصفح بدء الربط وتنتهي خلال 10 دقائق.
- حفظ Access/Refresh tokens بتشفير AES-256-GCM بمفتاح منفصل عن Gmail، وتجديد الرموز عند الحاجة.
- استيراد أحدث 50 رسالة من صندوق الوارد عند الضغط على «استيراد الوارد». يمكن اختيار الحساب من قائمة الحسابات في التطبيق.
- نسخ محلية: القراءة والأرشفة والحذف محليًا لا تُطبّق على Outlook. إعادة الاستيراد لا تعيد كتابة تعديلاتك المحلية.
- فصل الحساب يمسح رموزه، ويحتفظ بالحساب والرسائل المستوردة للتصفية. لسحب موافقة التطبيق لدى Microsoft استخدم صفحة أذونات حساب Microsoft أيضًا.
- لا إرسال عبر Graph، لا تنزيل للمرفقات، لا مزامنة تلقائية، لا استيراد كامل لتاريخ البريد أو للمجلدات الأخرى. قد تُعاد الرسالة المحذوفة نهائيًا محليًا إذا كانت لا تزال ضمن أحدث رسائل Outlook.
- لا تغييرات في مخطط قاعدة البيانات لهذا التحديث؛ يستخدم جدول الحسابات الموجود مع provider=outlook.

## 1. تثبيت التعديل على مشروع Replit الحالي

ارفع الملف `Zephyx-Microsoft-Update.zip` إلى `/home/runner/workspace`، ثم نفّذ في Shell:

```bash
cd /home/runner/workspace
unzip -p Zephyx-Microsoft-Update.zip apply.py | python3 - Zephyx-Microsoft-Update.zip /home/runner/workspace/project
```

المثبت يغيّر فقط الملفات المتعلقة بالتحديث، ويفحص نسخة كل ملف قبل التغيير، ويحفظ نسخة احتياطية للملفات القديمة. لا يلمس Secrets ولا `.env` ولا إعدادات `.replit` الحالية. إذا ظهر اختلاف في أحد الملفات يتوقف قبل التعديل؛ أرسل أسماء الملفات المختلفة لمراجعتها ولا تستبدلها قسرًا.

بعد ظهور `Microsoft update applied`:

```bash
cd /home/runner/workspace/project
pnpm install --frozen-lockfile
pnpm --dir artifacts/api-server exec vitest run src/modules/outlook
pnpm run verify
```

الاختبارات الخاصة بـMicrosoft تستخدم PostgreSQL مدمجًا للاختبار وطلبات Microsoft وهمية، ولا تستعمل حسابك أو قاعدة بياناتك الحقيقية.

## 2. إعداد تسجيل Microsoft الموجود عندك

في Microsoft Entra افتح تسجيل **Zephyx Mail** نفسه:

1. Authentication → Add Redirect URI → **Web**.
2. أضف الرابط التالي واحفظه؛ يمكنك إبقاء الرابط القديم إذا كان التطبيق القديم لا يزال مستخدمًا:

```text
https://zephyx-mail--shehabalsharaby.replit.app/api/auth/microsoft/callback
```

3. API permissions → Add a permission → Microsoft Graph → Delegated permissions: أضف `User.Read` و`Mail.Read`. يطلب التطبيق كذلك `offline_access` لتجديد الوصول. قد تحتاج موافقة مسؤول المؤسسة وفق سياساتها.
4. Overview: انسخ **Application (client) ID**، وليس Object ID.
5. Certificates & secrets: استخدم Client secret صالحًا، أو أنشئ واحدًا جديدًا إذا لم تعد لديك قيمته. انسخ **Value** وليس Secret ID. لا ترسله في المحادثة.
6. Supported account types تحدد من يمكنه الاتصال. لتسجيل أحادي المؤسسة استخدم Directory (tenant) ID. استخدم `common` فقط إذا كان التسجيل يدعم أنواع الحسابات المتعددة المطلوبة. دعم Outlook الشخصي يتطلب أن تسمح إعدادات التسجيل بحسابات Microsoft الشخصية.

## 3. Deployment secrets في Replit

أضف هذه المتغيرات إلى **إعدادات النشر**، وليس Google Cloud:

| المتغير | القيمة |
|---|---|
| ENABLE_OUTLOOK | true |
| MICROSOFT_CLIENT_ID | Application (client) ID من Entra |
| MICROSOFT_CLIENT_SECRET | قيمة Client secret من Entra |
| MICROSOFT_TENANT_ID | Directory (tenant) ID للتسجيل الأحادي، أو common للتسجيل المتعدد المناسب |
| MICROSOFT_REDIRECT_URI | https://zephyx-mail--shehabalsharaby.replit.app/api/auth/microsoft/callback |
| MICROSOFT_TOKEN_ENCRYPTION_KEY | مفتاح عشوائي جديد من 64 خانة hex، ولّده بالأمر أدناه |
| NOVAMAIL_WEB_URL | https://zephyx-mail--shehabalsharaby.replit.app |

لتوليد مفتاح Microsoft مرة واحدة:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

انسخ الناتج إلى `MICROSOFT_TOKEN_ENCRYPTION_KEY` ولا تشاركه. احتفظ بنفس المفتاح لاحقًا؛ تغييره يجعل الرموز المحفوظة غير قابلة لفك التشفير ويستلزم إعادة ربط الحسابات.

## 4. أخطاء النشر السابقة مستقلة عن Microsoft

إضافة Microsoft لا تعالج تلقائيًا أخطاء Gmail والإشعارات السابقة:

- إذا كان `ENABLE_GMAIL=true` فيلزم `GOOGLE_CLIENT_ID` و`GOOGLE_CLIENT_SECRET` و`GOOGLE_REDIRECT_URI` و`GMAIL_TOKEN_ENCRYPTION_KEY`. رابط Google الصحيح هو `https://zephyx-mail--shehabalsharaby.replit.app/api/auth/google/callback`. لا تضع مفاتيح Microsoft مكان مفاتيح Google.
- إذا لم تكن تريد Gmail الآن، يمكنك اختيار `ENABLE_GMAIL=false` مؤقتًا؛ هذا لا يربط Gmail.
- `NOTIFICATION_TOKEN_ENCRYPTION_KEY` يجب أن يكون hex صالحًا عند تفعيل الإشعارات. لا تستبدل مفتاحًا مستخدمًا لتشفير بيانات فعلية دون خطة لإعادة تسجيل الأجهزة. إذا لم تُستخدم الإشعارات بعد، يمكن توليد مفتاح جديد بالأمر السابق.
- اضبط `APP_BASE_URL` و`ALLOWED_ORIGINS` على رابط التطبيق HTTPS نفسه عند الحاجة. لا تستخدم رابط محرر Replit أو رابط المعاينة بدلاً من رابط النشر.
- أبقِ فحص إعدادات الإنتاج مفعّلًا؛ لا تحذف `validateProductionSecrets` لحل الخطأ.

للمشروع الموجود داخل `project` يكون أمر بناء النشر:

```bash
cd project && pnpm install --frozen-lockfile && pnpm run build
```

وأمر التشغيل المطابق لإعداد المنفذ الحالي لديك:

```bash
cd project && NODE_ENV=production PORT=5173 pnpm --dir artifacts/api-server run start
```

أعد النشر بعد حفظ المتغيرات. ثم افتح التطبيق → سجل الدخول إلى حساب Zephyx → الإعدادات → Microsoft / Outlook → ربط حساب Microsoft → استيراد الوارد.

## التحقق وحدوده

- اختبارات OAuth/المسارات وقاعدة البيانات: 22 اختبارًا.
- اختبارات قاعدة البيانات تطبق ترحيلات المشروع على قاعدة اختبار محلية معزولة.
- فحص TypeScript واختبارات الوحدة المعتادة وبناء API والواجهة باستخدام `pnpm run verify`.
- ESLint لملفات Microsoft الجديدة ومكوّن الواجهة.
- لم يتم الاتصال بمستأجر Microsoft الحقيقي أو النشر في حساب Replit. فحص المتصفح الآلي لم يكتمل لأن البيئة رفضت تشغيل Chromium؛ لا يُدّعى تحقق بصري للواجهة.
- السجلات الجديدة داخل `checks/microsoft/`. بقية سجلات checks تخص مراحل أقدم.

مراجع التنفيذ:
https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0
