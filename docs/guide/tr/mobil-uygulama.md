English: [mobile-app.md](../en/mobile-app.md)

# Remyral: telefona uygulama olarak yükleme ve anlık bildirimler (PWA)

## Ne bu?
Panel artık telefona (ve bilgisayara) **uygulama olarak yüklenebiliyor**: kendi ikonu, tam ekran pencere,
ve uygulama kapalıyken bile gelen **anlık bildirimler (push)**. Onay verme, işleri takip etme ve sohbet
telefondan yapılabiliyor (alttaki çubuk: Ana sayfa · Sohbet · Senden bekleyenler · İşler · Tümü).

## Yükleme
- **Android (Chrome):** Ayarlar → **Cihazlar** → **Uygulamayı kur** (ya da Chrome menüsü → *Uygulamayı yükle* / *Ana
  ekrana ekle*).
- **iPhone / iPad (Safari):** **Paylaş** → **Ana Ekrana Ekle**. Sonra Remyral'ı ana ekrandaki ikondan aç.
- **Bilgisayar (Chrome / Edge):** adres çubuğundaki yükle ikonu ya da Ayarlar → Cihazlar → **Uygulamayı kur**.

## Bildirimleri açmak
1. Uygulamada **Ayarlar → Cihazlar → Bu cihaz → Push bildirimlerini aç**.
2. Tarayıcı izin sorar → **İzin ver**.
3. Yeni bir cihaz eklemek **authenticator kodu** ister (çalınmış bir oturum kendi cihazını ekleyemesin diye).
4. İlk cihazda şu bildirimler otomatik açılır: onay bekleyenler, süresi dolmak üzere olan onaylar,
   başarısız işler, onay bekleyen deploy'lar, onay bekleyen otomasyonlar. Geri kalanı
   **Ayarlar → Bildirimler** ekranındaki **Push** sütunundan seçilir.
5. **Deneme bildirimi gönder** ile deneyebilirsin.

Bildirime dokununca ilgili sayfa açılır (ör. onay ekranı). Bildirimde sadece kısa bir başlık ve tek satır
metin olur; gizli bilgi, prompt ya da iş çıktısı **asla** gönderilmez — ayrıntı için uygulamayı açarsın.

## iPhone notu
- Bildirimler **sadece ana ekrana eklenmiş uygulamada** çalışır, **iOS / iPadOS 16.4 veya üstü** gerekir.
  Safari sekmesinde "önce ana ekrana ekle" uyarısı görürsün.
- İzni ana ekrandaki uygulamanın içinden, butona dokunarak vermelisin.
- Odak modları ve bildirim özeti iOS ayarlarına göre davranır.

## Cihazları yönetmek
**Ayarlar → Cihazlar → Push cihazları**: bildirim alan her tarayıcı / uygulama listelenir; **Kaldır** ile
kaldırılır. Şunlar da bildirimleri otomatik keser:
- Bu cihazda **Çıkış yap** (o cihaz kapanır), **Her yerden çıkış yap** veya şifre değişikliği (hepsi kapanır),
- güvenilen bir cihaz (**Güvenilen cihazlar** listesinden) kaldırılırsa ona bağlı push,
- uygulama **30 gün** hiç açılmazsa.

## Güncelleme ve çevrimdışı
- Yeni sürüm çıkınca üstte "**Remyral’ın yeni sürümü hazır.**" ve **Yenile** düğmesi çıkar; sen basınca yenilenir
  (kendiliğinden yenilenmez, yarım kalan form kaybolmasın diye).
- İnternet yokken "You are offline" sayfası görünür. Cihazda hesabına ait hiçbir veri saklanmaz; sadece
  uygulamanın kendi dosyaları (kod, yazı tipi) önbellekte durur.

## Kurulumda gerekenler (yönetici, bir kere)
- Bir Web Push (VAPID) anahtarı gerekir. En kolayı: **Ayarlar → Sunucu ayarları → Bildirimler**: **Web Push anahtarı
  (VAPID)** → **Sunucuda üret**, **Web Push iletişim adresi** alanına `mailto:<operatör adresi>` (ya da bir `https://`
  adres) yaz.
- Ya da ortam değişkenleriyle: anahtar secrets klasörüne konur: `vapid.pem` (EC P-256, sadece master okur);
  `PUSH_VAPID_PRIVATE_KEY_FILE=/run/secrets/remyral/vapid.pem` ve `PUSH_VAPID_SUBJECT=mailto:<operatör adresi>`.
  Anahtar ve iletişim adresi yoksa push kapalıdır, panel bunu söyler.
- Anahtar değişirse herkes bildirimi yeniden açmak zorunda kalır (panel kaç cihazın etkileneceğini söyler); anahtarı
  diğer anahtarlarla birlikte yedekle.

Teknik ayrıntı: [docs/design/p8-pwa.md](../../design/p8-pwa.md).
