# sawa Hub

خادم الحسابات والرنين والتوجيه. لا يحمل مكالمات ولا ملفات: الصوت والفيديو والملفات تنتقل مباشرة بين الجهازين (WebRTC مشفّر E2E).
يحفظ الخادم فقط: الرقم، الاسم، هاش مفتاح الحساب، قائمة الحظر، وبلاغات المشغّل. لا يكتب سجل دخول ولا عناوين IP على القرص.

## تشغيل محلي
    pip install aiohttp
    python hub/hub.py --host 127.0.0.1 --port 8791 --db hub.db
    python hub/test_hub.py        # 34 اختباراً

## واجهات API (JSON)
| المسار | الدور |
|---|---|
| `POST /api/register {name}` | إنشاء رقم من 9 خانات + مفتاح (5/ساعة/IP) |
| `POST /api/rotate {id,token}` | توليد مفتاح جديد وإبطال القديم (تسجيل خروج الأجهزة الأخرى) |
| `POST /api/report {id,token,target,reason}` | إبلاغ + حظر فوري للمُبلِّغ، ويُسجَّل للمراجعة |
| `POST /api/phone/start {id,token,phone}` | إرسال رمز SMS إلى رقم بصيغة E.164 |
| `POST /api/phone/verify {id,token,phone,code}` | التحقق وربط الرقم؛ يُحفظ HMAC وآخر 4 أرقام فقط |
| `GET /api/ice` | STUN وبيانات TURN قصيرة العمر (HMAC-SHA1 عبر coturn REST) |
| `GET /health` | `{ok:true}` بلا أعداد |
| `WS /presence` | حضور، رنين، قبول/رفض، حظر، lookup |
| `WS /ws` | ترحيل إشارات المكالمة (رسائل صغيرة فقط) |

## TURN (للشبكات الصارمة وبيانات الجوال)
- اضبط على الخادم: `TURN_URLS` (مفصولة بفواصل) و`TURN_SECRET` و`TURN_TTL` (افتراضي 3600).
- يوقّع الـ Hub اسم مستخدم منتهي الصلاحية وcredential لكل عميل عبر `/api/ice`؛ لا يُخزَّن أي سر دائم في التطبيق.
- ملف `deploy/coturn.conf.example` جاهز. على الخادم: `cp coturn.conf.example coturn.conf` ثم ضع نفس السر، وشغّل `docker compose --profile turn up -d`.
- بدون TURN يعمل الاتصال خلف معظم شبكات المنازل، لكنه قد يفشل خلف NAT المتماثل أو CGNAT.
- افتح في جدار الحماية: **3478/udp** و**3478/tcp** ومدى **49160–49200/udp** (ومدخل اللوحة السحابية إن وُجد).

## نشر على استضافة
المطلوب: مكان يشغّل حاوية أو بايثون ويعطي عنوان https دائماً (الرنين يحتاج اتصالاً مفتوحاً؛ الخدمات التي "تنام" لا تصلح).
1. `cp hub/deploy/.env.example hub/deploy/.env` وعدّل `DOMAIN` وTURN.
2. `docker compose -f hub/deploy/docker-compose.yml --project-directory . up -d --build`
3. أو `sudo bash hub/deploy/setup.sh` على Ubuntu/Debian جديد (يثبت Docker + Caddy + شهادة تلقائية).
4. ضع العنوان في `PL_HUB_URL` عند بناء التطبيقات، أو أدخله مرة واحدة في شاشة الإعداد.

## FCM (رنين التطبيق المغلق — اختياري)
ضع مسار ملف service account على الخادم في `FCM_SERVICE_ACCOUNT`، وثبّت `PyJWT` و`cryptography` (موجودان في Dockerfile). التطبيق يرفع توكن الجهاز عبر رسالة `push` في `/presence`.

## SMS (تأكيد رقم الهاتف — اختياري)
اضبط `TWILIO_ACCOUNT_SID` و`TWILIO_AUTH_TOKEN` و`TWILIO_VERIFY_SERVICE_SID` في بيئة الخادم، واستخدم `PHONE_HASH_SECRET` منفصلاً إن أمكن. بدون هذه المتغيرات تظهر الواجهة أن SMS غير مفعّل ولا تُنشأ أي رموز تجريبية. يحتفظ الخادم فقط بهاش HMAC للرقم وآخر أربع خانات لمنع ربط الرقم بأكثر من حساب؛ لا يحفظ الرقم كاملاً.
