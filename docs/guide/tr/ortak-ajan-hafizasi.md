English: [shared-agent-memory.md](../en/shared-agent-memory.md)

# Ortak ajan hafızası: bilgisayarındaki Claude Code, Codex ve Gemini CLI Remyral hafızasını kullanır

Remyral işleri zaten tek bir hafızayı paylaşır: proje başına kurallar, kararlar, bilgiler ve dersler, kişisel
kuralların ve ajanların öğrendikleri (bkz. [hafiza-katmanlari.md](hafiza-katmanlari.md)). **`remyral-worker
memory-mcp`** ile kendi çalıştırdığın ajanlar — Claude Code, Codex CLI, Gemini CLI, … — aynı hafızayı okur ve
öğrendiklerini ona geri önerir. Bütün ajanların için tek hafıza.

Ajan, `remyral-memory` adlı bir MCP sunucusu olarak şunları alır:

| Araç | Ne yapar |
| --- | --- |
| `memory_context` | Oturum başında: projenin hafızası, bir Remyral işinin aldığının aynısı — platform politikası, genel kurallar, kişisel kuralların (yalnızca izin verirsen, aşağıya bak), proje kuralları, kararlar, bilgiler, dersler — açıkça işaretlenmiş tek bir veri bloğu olarak. Codex ve Claude Code, Remyral'ın o runtime için öğrendiği dersleri de alır. Hiçbir projeye bağlı olmayan bir klasörde: yalnızca platform politikası, genel kurallar ve kişisel kuralların. |
| `memory_search` | Projenin hafızasında arar (yalnızca güncel kayıtlar) — proje izin veriyorsa anlamca, yoksa kelimeyle. Bağlı proje yoksa: genel ve kişisel kayıtlarında, kelimeyle. |
| `memory_propose` | Bir ders ya da bilgi önerir (kural ya da kararı yalnızca sen istersen). Öneri diğerleri gibi **Proje → Hafıza → Öneriler**'e düşer: sır içeren reddedilir, tekrarlar birleştirilir ve projenin *otomatik öğrenme* ayarı önce bir kişinin bakması gerekip gerekmediğine karar verir. Kurallar ve kararlar her zaman bir kişiyi bekler. Hiçbir şey doğrudan kaydedilmez. Bağlı bir proje gerekir. |

Sunucu Remyral ile **senin API anahtarınla** konuşur, makinenin worker kimliğiyle asla. Yalnızca senin görebildiğini
görür.

## 1. Programı edin

`remyral-worker`, Remyral worker'ının kullandığı imzalı programın kendisidir.

- **Remyral worker'ı olan bir bilgisayarda:** `remyral-worker` komutu zaten kurulu.
- **Başka bir bilgisayarda:** imzalı bir worker sürümünden `remyral-worker.mjs` dosyasını al (worker kurulumunun
  kullandığı dosya, bkz. [worker-install.md](../../ops/worker-install.md); SHA-256'sını sürüm manifestiyle
  karşılaştır) ve Node.js 24 ile çalıştır: `node /yol/remyral-worker.mjs memory-mcp …`. Bu rehberde
  `remyral-worker` yazan her yerde `node /yol/remyral-worker.mjs` kullan. Bunun için worker kurman ya da eşleştirmen
  gerekmez.

## 2. API anahtarı oluştur

Konsol → **Ayarlar → API anahtarları → Yeni token** (bkz. [api-anahtarlari.md](api-anahtarlari.md)):

- **Okuma** — gerekli (hafıza, arama, projeyi bulma).
- **Hafıza önerileri** (`memory:propose`) — ajanlar öğrendiklerini önerebilsin diye (operatör ve üstü).
- **Kişisel kurallarım** (`memory:personal`) — isteğe bağlı: kendi kişisel kuralların ajanlarının okuduğu hafızaya
  eklenir. Yalnızca seninkiler, başkasınınki asla. Bu bilgisayarda olmasını istemiyorsan kapalı bırak.

Token'ı (yalnızca bir kez gösterilir) yalnızca senin okuyabildiğin bir dosyaya koy:

```sh
mkdir -p ~/.config/remyral
touch ~/.config/remyral/token && chmod 600 ~/.config/remyral/token
# token'ı bir editörle ~/.config/remyral/token dosyasına yapıştır
```

Sunucu, başka kullanıcıların okuyabildiği bir token dosyasını reddeder. Dosya yerine `REMYRAL_TOKEN` ortam
değişkenini de kullanabilirsin. Token hiçbir zaman yazdırılmaz ya da loglanmaz.

## 3. Ajanlarını bağla

`https://remyral.example.com` yerine konsolunun adresini yaz. Her ajan sunucuyu kendisi başlatır.

**Claude Code**

```sh
claude mcp add remyral-memory --scope user \
  -e REMYRAL_URL=https://remyral.example.com \
  -e REMYRAL_TOKEN_FILE="$HOME/.config/remyral/token" \
  -- remyral-worker memory-mcp --agent claude-code
```

İsteğe bağlı, her oturum ajan aracı çağırmadan hafızayla başlasın diye — `~/.claude/settings.json` içinde bir
SessionStart hook'u:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "type": "command",
            "command": "remyral-worker memory-mcp --print-context --agent claude-code --url https://remyral.example.com --token-file ~/.config/remyral/token"
          }
        ]
      }
    ]
  }
}
```

**Codex CLI** — `~/.codex/config.toml`:

```toml
[mcp_servers.remyral-memory]
command = "remyral-worker"
args = ["memory-mcp", "--agent", "codex"]

[mcp_servers.remyral-memory.env]
REMYRAL_URL = "https://remyral.example.com"
REMYRAL_TOKEN_FILE = "<ev-dizinin>/.config/remyral/token"
```

**Gemini CLI** — `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "remyral-memory": {
      "command": "remyral-worker",
      "args": ["memory-mcp", "--agent", "gemini-cli"],
      "env": {
        "REMYRAL_URL": "https://remyral.example.com",
        "REMYRAL_TOKEN_FILE": "<ev-dizinin>/.config/remyral/token"
      }
    }
  }
}
```

Codex ve Gemini dosyalarında token dosyasının tam yolunu yaz (orada `~` açılmaz).

Sonra ajana "bu proje için Remyral hafızasını yükle" gibi bir şey söyle.

## 4. Hangi proje?

Sunucu projeyi şu sırayla seçer: araç çağrısının `project` argümanı; `--project <id>` (ya da `REMYRAL_PROJECT`);
yoksa ajanın başlatıldığı klasörün git remote'u `origin` olan Remyral projesi (https ve ssh remote'ları aynı eşleşir;
yalnızca `host/yol` gönderilir, remote adresinin tamamı asla). Birden çok proje eşleşirse araç bunu söyler — o zaman
`--project` ver.

**Bağlı proje yoksa** (kontrol düzlemi 0.12.1 ve worker 1.2.33'ten itibaren): klasörün git remote'u yoksa ya da
görebildiğin hiçbir proje onu kullanmıyorsa sunucu yine çalışır — bütün yapay zekâ işlerin için tek hafıza.
`memory_context` o zaman platform politikasını, genel kuralları ve (**Kişisel kurallarım** ile) kişisel kurallarını
döndürür, hiçbir projenin öğesini asla; blok `project=none` ile başlar ve bir projenin nasıl bağlanacağını söyler.
`memory_search` genel ve kişisel kayıtlarında kelimeyle arar. `memory_propose` "Not filed: bind a project to propose"
der — öneriler bir projenin gelen kutusunda incelenir ve henüz kişisel bir gelen kutusu yok. Proje bağlamak için
klasörün git remote'unu Remyral'da projenin deposu olarak ayarla (**Projeler → Depo**) ya da sunucuyu `--project <id>` ile
başlat.

Var olmayan ya da göremediğin bir proje kimliği hatadır (`project_not_found`) — `--project` ya da `project`
argümanında yazım hatası olup olmadığına bak.

## 5. Seçenekler

| Seçenek | Ortam değişkeni | Anlamı |
| --- | --- | --- |
| `--url <konsol>` | `REMYRAL_URL` | Konsol adresi; yalnızca https (http yalnızca `localhost` için). |
| `--token-file <yol>` | `REMYRAL_TOKEN_FILE` | Token dosyan (`chmod 600`). Ya da token `REMYRAL_TOKEN` içinde. |
| `--agent <ajan>` | `REMYRAL_AGENT` | `claude-code`, `codex`, `gemini-cli`, `opencode`, `pi`, `other`. Varsayılan: ajanın MCP istemci adından tahmin. |
| `--project <id>` | `REMYRAL_PROJECT` | Git remote yerine sabit proje. |
| `--print-context` | | Hafıza bloğunu bir kez yazdırıp çık (hook'lar için). |

## 6. Remyral'da ne görürsün

- Öneriler **Proje → Hafıza → Öneriler**'de "Remyral dışında çalışan Gemini CLI önerdi (`<sen>` kullanıcısının API
  anahtarıyla)" olarak görünür. Her öneri gibi kabul et, düzenle, türünü seç ya da reddet; otomatik öğrenme açıksa
  temiz dersler ve bilgiler kendiliğinden kabul edilebilir (ve geri alınabilir).
- Denetim kaydı her hafıza okumasını (`memory.agent.context`) ve her öneriyi (`memory.suggestion.propose`, kaynak
  `external`) token'la birlikte kaydeder.
- Sınırlar: istek başına 5 öğe, token başına saatte 20 öneri, kişi başına günde 100.

## 7. Sorun giderme

| Aracın mesajı | Ne yapmalı |
| --- | --- |
| "lacks a scope … memory:propose" | **Hafıza önerileri** kapsamlı bir token oluştur. |
| "refused the API token … expired / revoked" | Yeni bir token oluşturup dosyayı değiştir. |
| "Remyral memory without a project (no Remyral project you can see uses the repository …)" | Bağlı olmayan bir klasörde beklenen durum: genel ve kişisel hafızanı alırsın. Projenin hafızası için `--project` ver ya da projenin deposunu Remyral'da ayarla. |
| "Remyral has no such project that you can see (project_not_found)" | Proje kimliği (argüman ya da `--project`) yanlış ya da o projenin üyesi değilsin. |
| "Not filed: bind a project to propose" | Öneri için proje gerekir; bir proje bağla (4. bölüme bak). |
| "personal rules not shared with this token" | **Kişisel kurallarım** olmadan beklenen durum. |
| Sunucu başlamıyor; stderr "can be read by other users" diyor | Token dosyasına `chmod 600` uygula. |
