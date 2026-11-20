Zephyx Mail — AI Phishing: تعديل فقط بدون المشروع الكامل

هذا ZIP يحتوي فقط على الملفات المعدّلة/الجديدة، مع المسارات من جذر المشروع:
artifacts/ , lib/ , scripts/
لا يحتوي على project/ زائدة، أو node_modules، أو .env، أو قاعدة البيانات.

الطريقة السريعة في Replit:
1. أنشئ نسخة احتياطية أو Git commit قبل أي تعديل.
2. افتح Shell في نفس المجلد الذي يحتوي package.json وartifacts/ وlib/.
3. ارفع Zephyx-AI-Phishing-Overlay-Only.zip لهذا المجلد.
4. نفّذ:
   unzip -o Zephyx-AI-Phishing-Overlay-Only.zip -d .
5. أعد تشغيل التطبيق ثم افحص النتيجة.

تنبيه: unzip -o يستبدل الملفات المطابقة بالكامل. إذا عدّلت تلك الملفات بنفسك بعد نسخة
Zephyx-Mail-ALL-PHASES.zip الأصلية، استخدم ملف .patch بدلاً من ZIP:
    git apply --check Zephyx-AI-Phishing-Changes-Only.patch
    git apply Zephyx-AI-Phishing-Changes-Only.patch
إذا فشل --check لا تنفّذ git apply؛ فهذا يعني وجود اختلاف يحتاج مراجعة.
لا تستخدم ZIP وpatch معًا، لتجنب تطبيق التعديل مرتين.

للتشغيل الفعلي يلزم في أسرار الخادم إعداد THREAT_ANALYSIS_PROVIDER و
THREAT_ANALYSIS_API_URL و THREAT_ANALYSIS_API_KEY و THREAT_ANALYSIS_MODEL
ثم تفعيل موافقة المؤسسة (للأعمال) من Enterprise Security.
لا يقدّم اشتراك ChatGPT Plus رصيد API تلقائيًا.

اختبارات ما بعد التطبيق:
    pnpm install --frozen-lockfile
    pnpm run typecheck
    pnpm --dir artifacts/novamail-web run i18n:check
    node scripts/verify-ai-phishing-fix.mjs

ملاحظة: تم إجراء فحص مستقل للكود، ولكن لم يتم اختبار الاتصال بمزود AI حي أو
التطبيق الكامل على Replit. لا تستخدم بريدًا حساسًا للتجربة الأولى.
