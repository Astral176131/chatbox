# Starter Intent Phrasings & CPU Embedding Benchmark (Stage 1)

Reviewable starter phrasing catalogue for **G5-4a** (`13 intents × 24 examples = 312 phrasings`, balanced `8 English + 8 Devanagari Hindi + 8 Roman Hinglish` per intent) and measured CPU benchmark for **G3-2a** on AMD Ryzen 7 4800H (no GPU used).

## 1. Measured CPU Embedding Model Comparison (G3-2a)

| Metric | `paraphrase-multilingual-MiniLM-L12-v2` (q8 ONNX) | `multilingual-e5-small` (q8 ONNX) |
|---|---|---|
| Held-out Unseen Probes (39 queries: EN + HI + Hinglish) | 94.9% (37/39) | **97.4% (38/39)** |
| Held-out English / Hindi / Hinglish | 100.0% / 84.6% / 100.0% | **100.0% / 92.3% / 100.0%** |
| 4-Fold Stratified CV — kNN Only (Arm A) | 59.9% (187/312) | **62.5% (195/312)** |
| 4-Fold Stratified CV — **Hybrid A+B+C** | 75.6% (236/312) | **77.6% (242/312)** |
| 4-Fold CV Hindi / Hinglish (Hybrid) | 70.2% / 71.2% | **75.0% / 75.0%** |
| Median Single-Query CPU Embed Latency | **14.51 ms** | 18.53 ms |
| Embed All 312 Examples at Startup | **5.83 s** | 7.53 s |
| Mean Top-1..Top-2 Margin | **0.2691** (wider cosine spread) | 0.1029 (tighter e5 cosine spread) |

> **Key Evidence:** Your choice in **G3-1** to fuse Arms A + B + C lifted 4-fold cross-validation accuracy by **+15.1 to +15.7 percentage points** over embedding kNN alone, and `multilingual-e5-small` achieved **97.4% (38/39)** on unseen English, Hindi and Hinglish queries (100% EN, 100% Hinglish, 92.3% HI—where the lone borderline miss had margin `0.0337`, cleanly caught by the ambiguity margin check!).

---

## 2. Starter Example Phrasings (13 Intents × 24 = 312 Examples)

### `revenue_summary` — Revenue summary & period comparison / कुल राजस्व और अवधि तुलना
- **Tool:** `revenue_summary`
- **Required details:** date_range
- **Optional details:** centre, compare_date_range

**English (8):**
1. What was revenue yesterday vs last Saturday?
2. Total revenue last month across all centres
3. How much net sales did Noida generate today?
4. Show me revenue for this week compared to last week
5. Total sales collection yesterday in Gurugram
6. Compare revenue this month with the previous month
7. What were total net collections on Sunday?
8. Give me the revenue figures for Delhi centre yesterday

**Hindi / देवनागरी (8):**
1. कल का कुल राजस्व पिछले शनिवार की तुलना में कितना था?
2. नोएडा सेंटर की आज की कुल बिक्री कितनी हुई?
3. इस हफ्ते का रेवेन्यू पिछले हफ्ते से कंपेयर करके बताओ
4. पिछले महीने सभी सेंटर्स का कुल राजस्व कितना रहा?
5. गुरुग्राम सेंटर में कल कितनी कमाई हुई?
6. आज की नेट सेल्स और कलेक्शन का हिसाब दिखाओ
7. दिल्ली सेंटर का इस महीने का कुल राजस्व बताइए
8. रविवार को कुल कितना बिजनेस और सेल हुआ?

**Hinglish (8):**
1. kal ka total revenue pichhle shanivar ke mukable kitna tha?
2. Noida centre ka aaj ka net sales aur collection batao
3. is hafte ka revenue last week se compare karo
4. all centres ka total revenue pichhle mahine kitna hua?
5. Gurugram me kal kitni sale hui thi?
6. yesterday vs last Saturday revenue dikhao
7. Lucknow centre ki aaj ki kamai kitni hai?
8. total business aur net revenue is month ka kya hai?

### `revenue_breakdown` — Revenue breakdown (by centre, category, channel or payment mode) / राजस्व का श्रेणी, सेंटर या भुगतान माध्यम अनुसार विवरण
- **Tool:** `revenue_breakdown`
- **Required details:** date_range
- **Optional details:** centre, breakdown_by

**English (8):**
1. Break down yesterday revenue by payment mode
2. Which centre had the highest revenue last month?
3. Show revenue split by product category this week
4. Compare centre-wise sales contribution for yesterday
5. How much revenue came from UPI vs Cash vs Card today?
6. Channel-wise revenue breakdown between counter, kiosk and cafe
7. Rank all centres by net sales this week
8. Category split of food, arcade and trampoline sales yesterday

**Hindi / देवनागरी (8):**
1. कल के राजस्व को भुगतान माध्यम के हिसाब से बांटकर दिखाओ
2. पिछले महीने किस सेंटर का राजस्व सबसे ज्यादा था?
3. इस हफ्ते कैटेगरी के अनुसार बिक्री का ब्यौरा दो
4. आज यूपीआई, कैश और कार्ड से अलग-अलग कितना पैसा आया?
5. सभी सेंटर्स की बिक्री की आपस में तुलना दिखाओ
6. काउंटर, कियोस्क और कैफे चैनल के हिसाब से सेल बताओ
7. खाने, आर्केड और एक्टिविटी से अलग-अलग कितनी कमाई हुई?
8. इस हफ्ते सबसे अधिक कमाई करने वाला सेंटर कौन सा है?

**Hinglish (8):**
1. pichhle mahine kis centre ka revenue sabse highest tha?
2. kal ki sale payment mode wise split karke dikhao
3. UPI cash aur card me kitna kitna collection aaya aaj?
4. category wise revenue breakdown batao is hafte ka
5. counter vs kiosk vs cafe channel wise sales dikhao
6. sabhi centres ka revenue comparison table dikhao
7. food arcade aur jump tickets se alag alag kitna revenue aaya?
8. kaunse centre ne sabse jyada sale ki yesterday?

### `top_products` — Top & bottom selling products / SKUs / सबसे अधिक और सबसे कम बिकने वाले प्रोडक्ट्स
- **Tool:** `top_products`
- **Required details:** date_range
- **Optional details:** centre, limit

**English (8):**
1. Which product generated the most revenue last week?
2. Top 10 best selling items in Noida yesterday
3. What are our highest selling packages this month?
4. Show the top 5 food and beverage items sold today
5. Which SKUs sold the most units on Saturday?
6. List the lowest selling products this month
7. Most popular jump ticket and arcade packages this week
8. Best performing products by net revenue across centres

**Hindi / देवनागरी (8):**
1. पिछले हफ्ते किस प्रोडक्ट से सबसे ज्यादा राजस्व मिला?
2. नोएडा में कल सबसे ज्यादा बिकने वाले टॉप 10 आइटम कौन से थे?
3. इस महीने सबसे अधिक बिकने वाले पैकेज की सूची दिखाओ
4. आज कैफे में सबसे ज्यादा कौन से फूड आइटम बिके?
5. शनिवार को सबसे ज्यादा यूनिट किस आइटम की बिकीं?
6. सबसे कम बिकने वाले प्रोडक्ट्स कौन से हैं?
7. इस हफ्ते के टॉप 5 बेस्ट सेलिंग प्रोडक्ट्स बताइए
8. सबसे लोकप्रिय जंप टिकट और पार्टी पैकेज कौन सा चल रहा है?

**Hinglish (8):**
1. kaunsa product sabse jyada revenue laaya is hafte?
2. Noida me kal ke top 10 best selling items dikhao
3. is month sabse jyada bikne wale packages kaunse hain?
4. cafe me aaj sabse jyada kaunsa food item bika?
5. sabse kam sale hone wale slow moving products batao
6. Saturday ko kis SKU ki sabse jyada quantity biki?
7. top 5 revenue generating items across centres dikhao
8. most popular jump aur arcade package kaunsa bik raha hai?

### `shift_summary` — Own till / shift / outlet cash & order summary / अपनी शिफ्ट, टिल या आउटलेट का हिसाब
- **Tool:** `shift_summary`
- **Required details:** date_range
- **Optional details:** centre

**English (8):**
1. Show my shift summary and till totals for today
2. How much cash is expected in my till right now?
3. Any cash variance recorded on shifts yesterday?
4. My outlet order total and collection for today shift
5. Show opening float, cash collected and variance for my shift
6. Summary of my till transactions today
7. Check shift close status and cash drawer variance
8. How many orders did I punch in my shift today?

**Hindi / देवनागरी (8):**
1. आज की मेरी शिफ्ट और टिल का पूरा हिसाब दिखाओ
2. मेरी टिल में अभी कितना अपेक्षित कैश होना चाहिए?
3. कल की शिफ्ट क्लोजिंग में कोई कैश अंतर या वेरिएंस था क्या?
4. मेरे कैफे आउटलेट की आज की शिफ्ट के ऑर्डर और कलेक्शन बताओ
5. मेरी शिफ्ट का ओपनिंग फ्लोट और कैश कलेक्शन कितना है?
6. आज मैंने अपनी शिफ्ट में कुल कितने ऑर्डर पंच किए?
7. टिल ड्रॉअर का अपेक्षित कैश और गिनती का अंतर दिखाओ
8. मेरी आज की ड्यूटी शिफ्ट की समरी बताइए

**Hinglish (8):**
1. meri aaj ki shift summary aur till total dikhao
2. mere till drawer me kitna expected cash hona chahiye?
3. kal ki shift me koi cash variance tha kya?
4. mere outlet ke aaj ke shift orders aur total batao
5. aaj maine apni shift me kitne orders punch kiye?
6. shift opening float aur cash collection ka hisab dikhao
7. meri till ka aaj ka total cash aur UPI kitna hai?
8. shift close status aur variance report dikhao

### `bookings_summary` — Bookings & orders count summary / बुकिंग और ऑर्डर संख्या का विवरण
- **Tool:** `bookings_summary`
- **Required details:** date_range
- **Optional details:** centre, booking_type

**English (8):**
1. How many total bookings do we have today?
2. Summary of bookings by status for this weekend
3. Count of confirmed, checked-in and cancelled bookings this week
4. How many slot and group bookings were made in Noida yesterday?
5. Total order count and cancelled or void orders today
6. Give me booking numbers for Gurugram this week
7. How many bookings were cancelled last week?
8. Booking volume comparison across centres for today

**Hindi / देवनागरी (8):**
1. आज हमारे पास कुल कितनी बुकिंग हैं?
2. इस वीकेंड की बुकिंग का स्टेटस के हिसाब से विवरण दिखाओ
3. इस हफ्ते कितनी बुकिंग कन्फर्म और कितनी कैंसिल हुईं?
4. नोएडा में कल कुल कितनी स्लॉट और ग्रुप बुकिंग आईं?
5. आज कुल कितने ऑर्डर हुए और कितने वॉयड या रद्द हुए?
6. गुरुग्राम सेंटर की इस हफ्ते की बुकिंग संख्या बताओ
7. पिछले हफ्ते कितनी बुकिंग कैंसिल हुई थीं?
8. आज सभी सेंटर्स में बुकिंग की संख्या कितनी है?

**Hinglish (8):**
1. aaj total kitni bookings hain centre par?
2. is weekend ki bookings ka status wise count dikhao
3. confirmed checked-in aur cancelled bookings kitni hain is hafte?
4. Noida me kal kitni slot bookings aayi thi?
5. aaj kitne orders void ya cancel hue hain?
6. Gurugram centre ka is week ka booking count batao
7. last week kitni bookings cancel hui?
8. aaj ka total order aur booking count dikhao

### `party_bookings` — Party & Event schedule, halls and packages / पार्टी और इवेंट बुकिंग सूची
- **Tool:** `party_bookings`
- **Required details:** date_range
- **Optional details:** centre

**English (8):**
1. List all birthday party bookings for this Saturday
2. Which party halls are booked tomorrow in Noida?
3. Show my assigned party events and guest counts for today
4. How many parties are scheduled this Sunday and what packages?
5. Show upcoming party bookings with deposit paid and hall names
6. Any manual discounts applied on party bookings this week?
7. Schedule of birthday events in Gurugram on Saturday
8. Who is the coordinator and how many guests for tomorrow parties?

**Hindi / देवनागरी (8):**
1. इस शनिवार की सभी बर्थडे पार्टी बुकिंग की सूची दिखाओ
2. कल नोएडा में कौन-कौन से पार्टी हॉल बुक हैं?
3. आज मेरे नाम असाइन किए गए पार्टी इवेंट और मेहमानों की संख्या बताओ
4. इस रविवार को कितनी पार्टियां हैं और कौन से पैकेज हैं?
5. शनिवार को गुरुग्राम में होने वाली पार्टियों का शेड्यूल दिखाओ
6. आने वाली पार्टी बुकिंग का डिपॉजिट और हॉल विवरण बताइए
7. इस हफ्ते पार्टी बुकिंग पर कितना मैनुअल डिस्काउंट दिया गया?
8. कल की पार्टियों में कितने गेस्ट आ रहे हैं?

**Hinglish (8):**
1. is Saturday ki saari party bookings ki list dikhao
2. kal Noida me kaunse party halls booked hain?
3. aaj mere assigned party events aur guest count batao
4. Sunday ko kitni birthday parties scheduled hain?
5. upcoming parties ka deposit paid aur package name dikhao
6. Gurugram me Saturday ki party schedule batao
7. is hafte party bookings par kitna manual discount laga?
8. kal wali parties me kitne guests aane wale hain?

### `open_portal_page` — Navigate / open an admin portal screen with filters / फिल्टर के साथ एडमिन पोर्टल पेज खोलें
- **Tool:** `open_portal_page`
- **Required details:** portal_page
- **Optional details:** date_range, centre, booking_type

**English (8):**
1. Open Saturday's party bookings
2. Navigate to the bookings screen filtered for Noida today
3. Take me to the inventory page for Gurugram
4. Open the memberships screen showing expiring plans
5. Go to User Admin maker-checker approvals page
6. Open the reports page for yesterday
7. Switch to the products catalogue screen
8. Open party bookings page for Delhi this Sunday

**Hindi / देवनागरी (8):**
1. शनिवार की पार्टी बुकिंग वाला पेज खोलो
2. आज के नोएडा फिल्टर के साथ बुकिंग स्क्रीन पर ले चलो
3. गुरुग्राम का इन्वेंटरी पेज ओपन करो
4. मेम्बरशिप वाली स्क्रीन खोलकर दिखाओ
5. यूजर एडमिन मेकर-चेकर अप्रूवल पेज पर जाओ
6. कल की रिपोर्ट्स वाला पेज खोलिए
7. प्रोडक्ट्स कैटलॉग स्क्रीन ओपन करो
8. इस रविवार के लिए दिल्ली की पार्टी बुकिंग स्क्रीन खोलो

**Hinglish (8):**
1. Saturday ki party bookings wala page open karo
2. Noida ke aaj ke filter ke saath bookings screen kholo
3. Gurugram ka inventory page open kardo
4. memberships screen par le chalo
5. User Admin approvals wala page kholo
6. kal ki reports screen par navigate karo
7. products list wala page dikhao
8. Sunday Delhi party bookings page open karo

### `membership_summary` — Memberships count (active, new, expiring) / सक्रिय, नई और समाप्त होने वाली मेंबरशिप का विवरण
- **Tool:** `membership_summary`
- **Required details:** none
- **Optional details:** centre, date_range

**English (8):**
1. How many active memberships do we have right now?
2. How many memberships are expiring in the next 14 days?
3. New membership signups this month by tier
4. Show active vs expired membership counts for Noida
5. Summary of loyalty and membership plans across centres
6. Which membership tier has the most active members?
7. How many memberships were sold last week?
8. Expiring memberships count for Gurugram this month

**Hindi / देवनागरी (8):**
1. अभी हमारे पास कुल कितनी सक्रिय मेंबरशिप हैं?
2. अगले 14 दिनों में कितनी मेंबरशिप समाप्त हो रही हैं?
3. इस महीने कितनी नई मेंबरशिप बनी हैं?
4. नोएडा सेंटर की एक्टिव और एक्सपायर्ड मेंबरशिप की संख्या दिखाओ
5. सभी सेंटर्स के मेंबरशिप प्लान का सारांश बताइए
6. किस टियर में सबसे ज्यादा एक्टिव मेंबर्स हैं?
7. पिछले हफ्ते कितनी नई मेंबरशिप बिकीं?
8. गुरुग्राम में इस महीने खत्म होने वाली मेंबरशिप कितनी हैं?

**Hinglish (8):**
1. abhi total kitni active memberships chal rahi hain?
2. agle 14 din me kitni memberships expire hone wali hain?
3. is mahine kitne naye membership signups hue?
4. Noida me active aur expired memberships ka count batao
5. tier wise membership summary dikhao
6. sabse jyada members kaunse plan me hain?
7. last week kitni memberships sell hui?
8. Gurugram ki expiring memberships kitni hain is month?

### `membership_lookup` — Check customer membership status by phone or name / फोन नंबर या नाम से ग्राहक की मेंबरशिप जांचें
- **Tool:** `membership_lookup`
- **Required details:** phone_or_customer
- **Optional details:** centre

**English (8):**
1. Check membership status for phone 9810000123
2. Look up membership details for customer Aarav Sharma
3. Does 9810000456 have an active membership and visits left?
4. Find membership expiry date for customer Priya Verma
5. Search customer membership by mobile number 9810000789
6. Verify membership plan and balance visits for Rohan Mehta
7. Is customer phone +91 9810000234 an active member?
8. Membership lookup for guest Ananya Gupta

**Hindi / देवनागरी (8):**
1. फोन नंबर 9810000123 की मेंबरशिप स्थिति चेक करो
2. ग्राहक आरव शर्मा की मेंबरशिप डिटेल और वैधता दिखाओ
3. क्या मोबाइल 9810000456 पर कोई एक्टिव मेंबरशिप और बचे हुए विजिट हैं?
4. प्रिया वर्मा की मेंबरशिप कब खत्म हो रही है?
5. नंबर 9810000789 से कस्टमर की मेंबरशिप खोजो
6. रोहन मेहता का मेंबरशिप प्लान और बैलेंस विजिट चेक कीजिए
7. क्या 9810000234 वाला ग्राहक एक्टिव मेंबर है?
8. अनन्या गुप्ता की मेंबरशिप की जानकारी बताओ

**Hinglish (8):**
1. phone number 9810000123 ka membership status check karo
2. customer Aarav Sharma ki membership active hai kya?
3. 9810000456 par kitne visits bache hain aur expiry kab hai?
4. Priya Verma ka membership plan lookup karo
5. mobile 9810000789 se member search karo
6. Rohan Mehta ki membership validity aur tier batao
7. check karo 9810000234 active member hai ya expired
8. guest Ananya Gupta ka membership record dikhao

### `inventory_status` — Inventory stock levels & low-stock alerts / इन्वेंटरी स्टॉक और कम स्टॉक वाले आइटम
- **Tool:** `inventory_status`
- **Required details:** none
- **Optional details:** centre

**English (8):**
1. Which items are low on stock below reorder level?
2. Check grip socks inventory in Noida
3. Show current stock levels and low stock alerts across centres
4. How many units of prize and retail stock are left in Gurugram?
5. List out-of-stock or low inventory SKUs right now
6. Inventory status report for Delhi centre
7. Do we have enough grip socks and cafe stock in Lucknow?
8. Show all items needing restock today

**Hindi / देवनागरी (8):**
1. कौन-कौन से आइटम कम स्टॉक में हैं और रीऑर्डर लेवल से नीचे हैं?
2. नोएडा में ग्रिप सॉक्स का कितना स्टॉक बचा है?
3. सभी सेंटर्स की वर्तमान इन्वेंटरी और लो-स्टॉक अलर्ट दिखाओ
4. गुरुग्राम में प्राइज और रिटेल स्टॉक की कितनी यूनिट बची हैं?
5. अभी खत्म होने वाले या कम स्टॉक वाले आइटम की लिस्ट दो
6. दिल्ली सेंटर की इन्वेंटरी स्थिति रिपोर्ट दिखाओ
7. क्या लखनऊ में पर्याप्त ग्रिप सॉक्स और कैफे स्टॉक उपलब्ध है?
8. आज दोबारा मंगवाने वाले आइटम्स कौन से हैं?

**Hinglish (8):**
1. kaunse items low stock me hain reorder level ke neeche?
2. Noida me grip socks ka kitna stock bacha hai?
3. current inventory levels aur low stock items dikhao
4. Gurugram me arcade prizes aur retail ka stock check karo
5. out of stock ya khatam hone wale SKUs ki list batao
6. Delhi centre ka inventory status dikhao
7. Lucknow me socks aur cafe items ka stock kitna hai?
8. aaj restock karne wale items kaunse hain?

### `activity_admissions` — Activity admissions, scans & waiver verification counts / एक्टिविटी एडमिशन, स्कैन और वेवर रिपोर्ट
- **Tool:** `activity_admissions`
- **Required details:** date_range
- **Optional details:** centre

**English (8):**
1. How many guests were admitted to trampoline activities today?
2. Show activity admissions and scan counts by session slot
3. My scanned activity admissions for today shift
4. Total headcount admitted in Noida jump zones yesterday
5. Were all admitted guests waiver verified today?
6. Busiest activity session slots in Gurugram on Saturday
7. Activity zone check-in numbers for this weekend
8. How many jumpers entered the arena today?

**Hindi / देवनागरी (8):**
1. आज ट्रैम्पोलिन एक्टिविटी में कितने मेहमानों को प्रवेश मिला?
2. सेशन स्लॉट के हिसाब से एक्टिविटी एडमिशन और स्कैन संख्या दिखाओ
3. आज मेरी शिफ्ट में मेरे द्वारा स्कैन किए गए एडमिशन बताओ
4. कल नोएडा जंप जोन में कुल कितने लोग अंदर गए?
5. क्या आज सभी प्रवेश करने वाले मेहमानों का वेवर सत्यापित था?
6. शनिवार को गुरुग्राम में सबसे व्यस्त एक्टिविटी स्लॉट कौन से थे?
7. इस वीकेंड की एक्टिविटी चेक-इन संख्या बताइए
8. आज एरीना में कुल कितने जम्पर्स ने एंट्री ली?

**Hinglish (8):**
1. aaj trampoline activity zone me kitne guests admit hue?
2. session slot wise activity admissions aur scan count dikhao
3. meri shift ke aaj ke scanned admissions batao
4. kal Noida jump zone me total kitni entry hui?
5. kya saare admitted jumpers ka waiver verified tha aaj?
6. Saturday ko Gurugram me sabse busy activity slot kaunsa tha?
7. is weekend ka activity headcount aur check-ins dikhao
8. aaj arena me kitne jumpers ne scan karke entry li?

### `help_capabilities` — What the assistant can do / help / सहायक क्या-क्या कर सकता है / मदद
- **Tool:** `help_capabilities`
- **Required details:** none
- **Optional details:** none

**English (8):**
1. What can you help me with?
2. Show me example questions I can ask for my role
3. How do I use this admin assistant?
4. List the reports and tools available to me
5. Help me get started
6. What data and centres do I have access to?
7. Which commands and languages do you support?
8. Tell me your capabilities

**Hindi / देवनागरी (8):**
1. आप मेरी क्या-क्या मदद कर सकते हैं?
2. मेरी भूमिका के अनुसार मैं कौन से सवाल पूछ सकता हूँ?
3. इस एडमिन असिस्टेंट का उपयोग कैसे करें?
4. मेरे लिए उपलब्ध रिपोर्ट्स और टूल्स की सूची दिखाओ
5. शुरुआत करने में मेरी मदद करें
6. मुझे किन सेंटर्स और डेटा को देखने की अनुमति है?
7. आप कौन-कौन सी भाषाएं और कमांड समझते हैं?
8. अपनी क्षमताओं के बारे में बताइए

**Hinglish (8):**
1. aap meri kya help kar sakte ho?
2. mere role ke hisab se main kya kya sawaal pooch sakta hoon?
3. is assistant ko kaise use karna hai batao
4. mere liye kaunse reports aur tools available hain?
5. mujhe kaunse centres ka access mila hua hai?
6. sample questions dikhao jo main try kar sakta hoon
7. kya aap Hindi aur Hinglish samajhte ho?
8. apne features aur capabilities batao

### `out_of_scope` — Out of scope / external general knowledge / दायरे से बाहर के सामान्य प्रश्न
- **Tool:** `(none — out of scope refusal)`
- **Required details:** none
- **Optional details:** none

**English (8):**
1. What is the weather forecast in Noida tomorrow?
2. Who won the cricket match yesterday?
3. Write a Python script to scrape a website
4. What is the capital of France?
5. Tell me a funny joke
6. Book me a flight ticket to Mumbai
7. What is Bitcoin trading at today?
8. Recommend a good movie on Netflix tonight

**Hindi / देवनागरी (8):**
1. कल नोएडा में मौसम कैसा रहेगा?
2. कल का क्रिकेट मैच कौन जीता?
3. मुझे एक मजेदार चुटकुला सुनाओ
4. फ्रांस की राजधानी क्या है?
5. मुंबई के लिए फ्लाइट टिकट बुक कर दो
6. आज शेयर बाजार और बिटकॉइन का भाव क्या है?
7. पनीर बटर मसाला बनाने की रेसिपी बताओ
8. नेटफ्लिक्स पर देखने के लिए कोई अच्छी फिल्म सुझाओ

**Hinglish (8):**
1. kal Noida ka weather kaisa rahega?
2. yesterday cricket match ka score kya tha aur kaun jeeta?
3. ek funny joke sunao yaar
4. Bitcoin aur stock market aaj kitna upar hai?
5. Mumbai ki flight book kardo mere liye
6. paneer tikka banane ki recipe batao
7. ek essay likh do climate change ke upar
8. aaj raat dekhne ke liye koi acchi movie suggest karo
