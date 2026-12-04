# SF360 सेलर डैशबोर्ड

आपके Shadowfax 360 (SF 360) सेलर अकाउंट को एक ही जगह से चलाने के लिए एक प्राइवेट वेब ऐप। यह फ़ोन और कंप्यूटर दोनों पर चलता है।

**पूरी तरह फ़्री प्लान पर चलता है, कोई कार्ड या बिलिंग नहीं:**

| हिस्सा | कहाँ चलता है |
|---|---|
| वेबसाइट और लॉग इन | Firebase (Spark, फ़्री): `https://naamdevseets-sf360.web.app` |
| API (Shadowfax से बात, webhook, हर 2 घंटे का sync) | Cloudflare Workers (फ़्री) |
| डेटा (ऑर्डर, पते, सेटिंग) | Cloudflare D1 database (फ़्री) |

- Shadowfax की API key सिर्फ़ Cloudflare Worker के encrypted secret में रहती है। ब्राउज़र तक कभी नहीं जाती।
- NAAMDEV का डेटा, rules, websites और Render सर्वर इससे बिल्कुल नहीं छुए जाते।

## यह ऐप क्या करता है

| काम | कहाँ |
|---|---|
| डैशबोर्ड: Booked, Pickup pending, In transit, Out for delivery, Delivered, NDR, RTO, Cancelled की गिनती। COD बनाम प्रीपेड का हिसाब और आज के पिकअप | **Dashboard** |
| नया ऑर्डर: पहले तीनों पिनकोड (पिकअप, डिलीवरी, रिटर्न) की जाँच, फिर बुकिंग। AWB अपने आप सेव होता है। चाहें तो शिपिंग चार्ज का अनुमान भी देख सकते हैं | **New** |
| CSV या Excel (.xlsx) से एक साथ कई ऑर्डर, हर लाइन का अलग नतीजा, और फ़ेल हुई लाइनें दोबारा डाउनलोड करने की सुविधा | **Bulk upload** |
| ऑर्डर लिस्ट: नाम, फ़ोन, ऑर्डर ID या AWB से खोज। स्टेटस और तारीख से फ़िल्टर। CSV एक्सपोर्ट | **Orders** |
| ऑर्डर का पूरा टाइमलाइन, डिस्पैच से पहले एडिट, कन्फ़र्म करके कैंसल, डिलीवरी फ़ेल होने पर दोबारा भेजना या वापस मँगाना (NDR), लेबल PDF, और POD | ऑर्डर पर टैप करें |
| पिकअप का इंतज़ार कर रहे ऑर्डर, तारीख के हिसाब से | **Pickups** |
| रिटर्न (रिवर्स पिकअप) बुक करना और ट्रैक करना | **Returns** |
| पिकअप और रिटर्न के पते, डिफ़ॉल्ट सेटिंग, और वेबहुक की जानकारी | **Settings** |

स्टेटस तीन तरह से अपडेट होता है:

- **Webhook:** Shadowfax स्टेटस बदलते ही API को बता देता है।
- **बैकअप sync:** हर 2 घंटे में API खुद चालू शिपमेंट की ट्रैकिंग लाती है। यह इसलिए है क्योंकि Shadowfax फ़ेल हुआ वेबहुक दोबारा नहीं भेजता।
- **ऐप का refresh:** खुला हुआ ऐप हर ~15 सेकंड में नया डेटा ले आता है।

### जो Shadowfax API में नहीं है

वॉलेट और बैलेंस, बिलिंग और इनवॉइस, COD रेमिटेंस, वेट डिस्प्यूट, और API key या वेबहुक की सेटिंग। इनके लिए ऐप में **"Open in Shadowfax panel"** बटन है, जो https://shadowfax360.in/ खोलता है। इनके लिए ऐप कोई नकली डेटा नहीं दिखाता।

Shadowfax में पिकअप "शेड्यूल" करने का अलग API भी नहीं है। पिकअप की तारीख और स्लॉट ऑर्डर बुक करते समय ही दिए जाते हैं, और यह सिर्फ़ Seller pickup (marketplace) ऑर्डर में होता है।

## लॉग इन कैसे करें

1. https://naamdevseets-sf360.web.app खोलें।
2. **पहली बार:** **Create your account** दबाएँ। वही ई-मेल डालें जो `SF360_ALLOWED_EMAILS` में है, और एक नया पासवर्ड (कम से कम 8 अक्षर)।
   - अगर इस ई-मेल से NAAMDEV में पहले से अकाउंट है, तो सीधे उसी पासवर्ड से **Log in** करें।
3. ऐप ई-मेल वेरिफ़िकेशन माँगेगा। **Send verification link** दबाएँ, ई-मेल में आया लिंक खोलें, फिर **I have verified** दबाएँ।
4. पासवर्ड भूल जाएँ तो लॉग इन पेज पर **Forgot password** दबाएँ।

कोई भी अकाउंट बना सकता है, पर डैशबोर्ड सिर्फ़ allow-list वाले, वेरिफ़ाइड ई-मेल के लिए खुलता है। किसी और को "This account cannot use the dashboard" दिखेगा, और API उसके हर कॉल को मना कर देती है।

## पहली बार सेटअप

1. **फ़्री Cloudflare अकाउंट** (कार्ड नहीं लगता):
   1. https://dash.cloudflare.com/sign-up पर ई-मेल से अकाउंट बनाएँ और ई-मेल verify करें।
   2. **Workers & Pages** खोलें। वहीं **Account ID** कॉपी करें।
   3. https://dash.cloudflare.com/profile/api-tokens → **Create Token** → **Edit Cloudflare Workers** → Use template → **+ Add more** → **Account → D1 → Edit** → Account Resources में अपना अकाउंट चुनें → **Create Token** → token कॉपी करें।
2. **GitHub secrets** (repo → Settings → Secrets and variables → Actions → New repository secret):

   | Name | Value |
   |---|---|
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare का Account ID |
   | `CLOUDFLARE_API_TOKEN` | ऊपर बना Cloudflare token |
   | `SF360_SHADOWFAX_API_TOKEN` | Shadowfax पोर्टल → Integrations → **Get Testing Token** |
   | `SF360_ALLOWED_EMAILS` | वह ई-मेल जिससे लॉग इन करना है। एक से ज़्यादा हों तो कॉमा से अलग करें |

3. **Deploy:** `main` पर push होते ही अपने आप होता है। Actions टैब → **SF360 dashboard deploy** → **Run workflow** से हाथ से भी चला सकते हैं।
   - Workflow ख़ुद ये सब करता है: Cloudflare पर database और API बनाना, secrets डालना, Firebase में अलग website बनाना, और deploy।
   - Firebase के लिए NAAMDEV वाला keyless GitHub setup इस्तेमाल होता है, कोई नई key नहीं चाहिए।
   - Deploy के बाद Actions run की summary में website और API के पते दिखते हैं।

## Shadowfax key बदलना

1. Shadowfax पोर्टल → Integrations से नई key लें।
2. GitHub secret `SF360_SHADOWFAX_API_TOKEN` में नई key डालें।
3. Actions → **SF360 dashboard deploy** → **Run workflow** चलाएँ। Workflow नई key Cloudflare के encrypted secret में डाल देगा।

Key कोड में या log में कभी नहीं दिखती। ध्यान दें: staging और production की key अलग होती हैं। key उसी environment की होनी चाहिए जो चुना है।

### Staging से production पर जाना

ऐप पहले **staging** (टेस्ट) से जुड़ा है। ऊपर पीली पट्टी "TEST MODE" दिखती है, और वहाँ के ऑर्डर असली नहीं होते। staging में सब (बुकिंग, ट्रैकिंग, कैंसल) जाँचने के बाद production पर जाने के लिए:

1. Shadowfax पोर्टल → **Get Production Token** से key लें और `SF360_SHADOWFAX_API_TOKEN` में डालें।
2. GitHub → Settings → Secrets and variables → Actions → **Variables** में `SF360_SHADOWFAX_ENV` = `production` डालें।
3. Workflow चलाएँ।

Staging वाले ऑर्डर और उनकी गिनती अलग रहती है, production में नहीं मिलती।

## Webhook (लाइव स्टेटस)

1. ऐप में **Settings → Live status updates** में URL मिलेगा। वह Cloudflare वाला पता होता है: `https://sf360-api.<आपका-subdomain>.workers.dev/api/shadowfax-webhook`
2. वहीं **Show header to paste** दबाने पर header दिखेगा: `Authorization: Token …`
3. SFX 360 पोर्टल → Integrations → **Webhooks → Add New Webhook** में यह URL और header, forward और reverse दोनों के लिए डालें।

बिना सही header के आया हर कॉल 401 से रिजेक्ट होता है। आखिरी 5 वेबहुक Settings पेज पर दिखते हैं। पुराने लॉग 30 दिन बाद अपने आप मिट जाते हैं।

## सुरक्षा

- API हर कॉल पर Firebase लॉग इन token की जाँच करती है: Google की public keys से signature, project, expiry, वेरिफ़ाइड ई-मेल, और allow-list। फिर हर input को validate करती है।
- Shadowfax token, allow-list और webhook key सिर्फ़ Cloudflare के encrypted secrets में हैं, कोड या git में नहीं।
- API सिर्फ़ SF360 website से आए ब्राउज़र कॉल मानती है (CORS)।
- Website पर सख़्त security headers (CSP, HSTS, X-Frame-Options) लगे हैं।

## डेवलपर नोट्स

```
sf360-dashboard/
  worker/      Cloudflare Worker (TypeScript): Shadowfax client, API, webhook, cron sync, D1 migrations
  web/         React + Vite + TypeScript + Tailwind
  e2e/         Firebase Auth emulator + wrangler dev (local D1) + नकली Shadowfax + Playwright
  docs/SHADOWFAX_API.md   कौन-सा endpoint कहाँ इस्तेमाल हुआ (official docs के हिसाब से)
```

- यूनिट टेस्ट: `npm --prefix worker test` और `npm --prefix web test`
- पूरा end-to-end टेस्ट (असली Shadowfax, Firebase या Cloudflare को नहीं छूता): `bash e2e/run.sh`। इसके लिए पहले `npm install --prefix e2e` चलाएँ। Java भी चाहिए।
- Cloudflare free plan की सीमाएँ:
  - 1 लाख API कॉल/दिन।
  - हर कॉल में 50 बाहरी कॉल तक। इसीलिए bulk upload 20-20 ऑर्डर के batch में जाता है, और हर sync में ज़्यादा से ज़्यादा 2000 शिपमेंट चेक होते हैं।
