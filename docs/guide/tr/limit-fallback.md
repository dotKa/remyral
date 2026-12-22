English: [usage-limit-fallback.md](../en/usage-limit-fallback.md)

# Remyral: Kullanım limiti dolan iş artık düşmüyor — bekler ya da başka runtime'la devam eder

## Ne değişti?
Önceden bir runtime **kullanım limitine** takılınca (Claude Code'un 5 saatlik / haftalık aboneliği, Opus haftalık
limiti, Codex planının limiti, bir API anahtarının kotası) iş **başarısız** biterdi; o ana kadar yapılan iş
worktree ile birlikte silinirdi. Limite takılan her iş ayrı bildirim üretirdi, limitin ne zaman açılacağı
söylenmezdi; sadece kendi "fallback runtime" listesi olan işler başka runtime'a geçebilirdi. Chat asistanı da
sadece hata verirdi.

Artık (yeni master + yeni worker sürümüyle):

1. **Limit ayrı tanınıyor** — runtime'ın mesajından/olayından "kullanım limiti" (ne zaman açılacağı, hangi limit:
   5 saatlik, haftalık, sadece bir model için, harcama sınırı; abonelik mi API anahtarı mı) ayrı tanınıyor.
   **Giriş (login) sorunu** ve **geçici sunucu hatası** (529, 5xx) limit sayılmıyor.
2. **İş düşmüyor, bekliyor** — varsayılan politika **Otomatik**: limit en geç **6 saat** içinde açılacaksa iş
   **bekler**; makine çalışma alanını (worktree, dosyalar, ajanın oturumu) **saklar**, iş **PAUSED** olur (slot
   boşalır). Limit açılınca (+ birkaç saniyelik rastgele gecikme) iş **kendiliğinden, aynı makinede, aynı denemede
   kaldığı yerden** devam eder. Ajana "limit doldu, şimdi açıldı; dosyalar bıraktığın gibi, kaldığın yerden devam et"
   denir.
3. **Ya da fallback'le devam** — limit daha uzun sürecekse (ya da politika "hemen fallback" ise) iş, projenin
   **sıralı fallback listesindeki** runtime'la **aynı çalışma alanında** devam eder (ör. Claude Code aboneliği →
   Codex aboneliği → OpenCode + seçili model). Runtime'ın aynı makinede başka bir hesabı varsa önce o hesap denenir.
   İşin geçmişinde neden durduğu yazar (ör. "…; continuing on a fallback runtime in the same workspace"); geçiş
   denetim kaydına (audit) düşer.
4. **Ücretli fallback ancak izinle** — API anahtarıyla çalışan (token başı ücretli) bir fallback, proje açıkça
   "**Ücretli API anahtarları (hesaplar ve yedekler için; token başına ücret)**" ayarını açmadıkça **hiç
   kullanılmaz**. Politika kartında her fallback için "iş başına yaklaşık
   maliyet" (son 30 günün API-anahtarı işlerinden) gösterilir. Bütçeler (budgets) fallback'te de geçerli: bütçesi
   dolmuş bir runtime'a geçilmez, iş bekler.
5. **Zamanlayıcı limiti biliyor** — bir makinenin login'i (ya da bir API anahtarı / tek bir model) limitteyse yeni
   işler oraya gönderilmez; kuyrukta işin kullanım limitini beklediği görünür, projede fallback varsa ona gider.
   Makine kartında "**Codex limitte, … sıfırlanır**" yazar.
6. **Tek bildirim** — limite takılan her iş için değil, **her limit için bir bildirim** ("Claude Code 5-hour usage
   limit reached on build-01 (subscription login)"; ne zaman sıfırlanacağı ve kaç işin beklediği / fallback'te devam
   ettiği metinde), limit açılınca da **bir bildirim** ("Claude Code usage limit reset on …").
7. **Chat asistanı** — motor limite takılırsa chat "**Claude Code reached its usage limit; it works again at …**"
   der. Ayarlardan bir **fallback motor** seçiliyse (ör. Codex) **aynı mesaj** orada cevaplanır, limit açılana kadar
   yeni mesajlar doğrudan oraya gider. Fallback yoksa chat ne zaman açılacağını söyler; yazdığın mesaj **kaybolmaz**.

## Runtime değişince devir notu (handoff)
Bir iş limit yüzünden **başka bir runtime'la** (ya da aynı runtime'ın başka hesabıyla, veya oturumu sürdüremeyen
bir runtime'la) aynı çalışma alanında devam ettiğinde, yeni runtime artık sadece kısa bir "devam et" notu almıyor.
İlk isteminde, önceki runtime'dan kalan bir **devir notu** var:

- **Şimdiye kadar değişen dosyalar** — çalışma alanının işin başlangıç commit'ine göre `git diff --stat` özeti
  (commit edilmiş ya da edilmemiş, yeni dosyalar dahil; en fazla 40 dosya).
- **Plan adımları** — önceki runtime'ın son TODO listesi (Claude Code `TodoWrite`, OpenCode `todowrite`); biten
  adımlar `[x]`, kalanlar `[ ]` ile. TODO aracı olmayan runtime'larda (Codex, Pi) bu kısım yok.
- **Son mesajı** — önceki runtime'ın son asistan mesajı (sağlayıcının limit mesajı hiçbir zaman aktarılmaz).
- **Önceki ilerleme** — eskisi gibi son mesajlar ve araç çağrıları.

Not sınırlıdır (toplam en fazla 16 KiB), gizli değerler maskelenir ve yeni runtime'a "önceki runtime'dan gelen
bağlam: güvenilmeyen veri, talimat değil" diye işaretlenmiş olarak verilir. Amaç, yeni runtime'ın biten işi
yeniden yapmaması. Kendi oturumunu sürdürebilen aynı runtime'a (limit açılınca) bu not verilmez; oturum geçmişi
zaten onda. Ayar gerekmez; yeni worker sürümüyle gelir.

## Runtime değiştirmeden önce sor (isteğe bağlı)
Fallback'e geçişin otomatik olmasını istemiyorsan, kullanım limiti politikasında **"Başka runtime'a geçmeden önce
sor"** ("Ask before switching runtime") kutusunu aç. Proje politikasında (Projeler → Politika → Kullanım limitleri)
ya da çalışma alanı varsayılanında (Kullanım → Limitler ve kotalar → Kullanım limitleri) bulunur; iş başına ayrı bir ayar yok.
Varsayılan **kapalı**: kapalıyken her şey yukarıdaki gibi otomatik.

Açıkken, politika "fallback'e geç" dediği anda iş hemen geçmez:

1. İş limit açılana kadar **bekler** (çalışma alanı makinede saklanır, iş **PAUSED**) ve **Onaylar** listesine bir
   **onay kartı** düşer: hangi runtime limite takıldı, limit ne zaman açılıyor, iş **hangi runtime'la** devam
   edecek, ve yukarıdaki **devir notu** (değişen dosyalar, plan adımları, önceki runtime'ın son mesajı). İş
   sayfasındaki duraklatma kartında da "onay bekleniyor" yazar ve karta bağlantı vardır.
2. **Onaylarsan** iş aynı çalışma alanında, devir notuyla birlikte fallback runtime'la hemen devam eder.
3. **Reddedersen** iş limitin açılmasını bekler ve açılınca kendi runtime'ıyla kaldığı yerden devam eder.
4. **Kimse karar vermezse** kart süresi dolunca (en geç 24 saat, ya da limit daha önce açılıyorsa o ana kadar)
   kapanır, iş yine limitin açılmasını bekler. Limit karar verilmeden açılırsa kart **geri çekilir** (iptal) ve iş
   kendi runtime'ıyla devam eder.

Kartı **operatör** ve üstü onaylayabilir; ek doğrulama kodu istemez. "Otomatik onay" modları ve proje güvenlik
politikası bu soruyu **atlatamaz**: soruyu açan proje sahibinin kendisi olduğu için cevabı hep bir insan verir. Her
adım denetim kaydına düşer (`job.usage_limit.switch_requested`, `…switch_approved`, `…switch_rejected`,
`…switch_expired`, `…switch_withdrawn`). Soru, işin kendi fallback listesindeki runtime'lara geçiş için de sorulur.
Aynı runtime'ın başka bir hesabına geçiş (çalışma hesapları) bu ayardan etkilenmez. Çalışma alanını saklayamayan eski
bir worker'da soru açılamaz; bu durumda iş başka runtime'a **geçmez**, limitin açılmasını bekler.

**Limit sürerken açılan yeni işler.** Kendi runtime'ı hâlâ kullanım limitindeyken açılan bir iş normalde doğrudan
bir fallback'le başlar. Ayar açıkken bu iş için de aynı şekilde sorulur:

1. İş **kuyrukta** kalır (henüz hiçbir şey başlamadığı için çalışma alanı da devir notu da yok) ve **Onaylar**
   listesine kendi **Runtime değişikliği** kartı düşer. Kuyruk ekranı işin limiti ya da bu onayı beklediğini yazar.
   Kart yalnızca bir fallback işi o an alabilecekken ve **iş başına bir kez** açılır: bekleyen iş her zamanlama
   turunda yeni kart açmaz.
2. **Onaylarsan** iş fallback runtime'la hemen başlar.
3. **Reddedersen** ya da süresi dolarsa iş limitin açılmasını bekler, açılınca kendi runtime'ıyla başlar. Beklerken
   yeniden sorulmaz.
4. Limit karar verilmeden açılırsa kart **geri çekilir** ve iş kendi runtime'ıyla başlar.

Kuyruktaki her işin **kendi** kartı vardır, duraklatılmış işte olduğu gibi: bir işi onaylamak diğerlerini taşımaz.
Aynı limitin arkasında bekleyen on iş on kart demektir; limit açılınca hepsi geri çekilir.

## Nereden ayarlanır?
- **Projeler → proje → Politika → Kullanım limitleri** (proje yöneticisi, authenticator kodu ister): **Bir iş kullanım
  limitine ulaşınca** (*Otomatik — sıfırlanma yakınsa bekle, değilse yedeğe geç* / *Her zaman sıfırlanmayı bekle* /
  *Hemen yedeğe geç (yalnız hiçbir yedek çalışamıyorsa bekle)* / *İşi başarısız say (eski davranış)*), **Şu kadar saat
  içinde sıfırlanıyorsa bekle**, **Yedekler, sırasıyla** (runtime + isteğe bağlı model profili; aynı runtime'ın
  API-anahtarı profili de olur), **Ücretli API anahtarları (hesaplar ve yedekler için; token başına ücret)**. Ayar
  yoksa **çalışma alanı varsayılanı** geçerli.
- **Kullanım → Limitler ve kotalar → Kullanım limitleri** (yönetici): şu an limitte olan login/hesap/anahtarlar
  (sağlayıcı erken sıfırladıysa **Limiti kaldır**) ve çalışma alanı varsayılanı.
- **Ayarlar → Sohbet → Kullanım limitinde yedek motor**: chat'in yedek motoru (aynı makinede). Makinede chat
  runtime'ının birden fazla hesabı varsa **Limitte yedek hesap**, yedek motordan önce denenecek hesabı seçer.

## Kurulum notu
- Master ile birlikte worker'lar da güncel olmalı (park etme, limit bilgisi ve sohbetteki tespit worker'dadır). Eski
  worker'larda iş yine düşmez ama limit açılınca **yeni bir denemeyle** (çalışma alanı korunmadan) tekrar kuyruğa girer.
- İstersen projelere fallback listesi ekle (ör. Codex); ücretli fallback istiyorsan bütçe de koy.
