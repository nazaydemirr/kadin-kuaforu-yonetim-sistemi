# Kadın Kuaförü Yönetim Sistemi

Kadın Kuaförü Yönetim Sistemi, Veritabanı Yönetim Sistemleri dersi için geliştirilen bir web uygulamasıdır. Tek şubeli bir salonun müşteri, personel, hizmet, randevu, ödeme ve stok işlemlerini ortak bir yerel panelde bir araya getirir.

## Kullanılan teknolojiler

| Katman | Teknolojiler |
| --- | --- |
| Veritabanı | PostgreSQL 18.7, PL/pgSQL, `btree_gist` |
| Backend | Python, FastAPI, Uvicorn, Psycopg 3 ve python-dotenv |
| Frontend | HTML5, CSS3 ve Vanilla JavaScript |

## Database-First yaklaşımı

Şemanın ve örnek verilerin kaynağı [database/kuafor.sql](database/kuafor.sql) dosyasıdır. Tablolar, ilişkiler, kısıtlar, fonksiyonlar ve tetikleyiciler önce PostgreSQL’de kurulur. FastAPI mevcut şemayı Psycopg ile parametreli SQL sorguları üzerinden kullanır ve frontend’in eriştiği HTTP API’yi sunar. Yazma işlemlerinde PostgreSQL iş kurallarını uygular. Panel, geçersiz işlemlerde API’nin döndürdüğü Türkçe hata mesajını gösterir.

## Proje klasör yapısı

```text
kadin_kuaforu/
├── .gitignore
├── README.md
├── backend/
│   ├── database.py
│   ├── main.py
│   └── requirements.txt
├── database/
│   └── kuafor.sql
└── frontend/
    ├── index.html
    ├── script.js
    └── style.css
```

Yerel kurulum sırasında bağlantı ayarları için `backend/.env`, Python bağımlılıkları için `.venv/` oluşturulur. Git bu dosya ve dizini yok sayar.

## Veritabanı mimarisi

| Nesne | Sayı |
| --- | ---: |
| Tablo | 18 |
| Yabancı anahtar | 19 |
| Birleşik birincil anahtar | 3 |
| Normal PostgreSQL fonksiyonu | 6 |
| Tetikleyici fonksiyonu | 17 |
| Tetikleyici | 50 |

Kişi, müşteri ve personel tabloları, randevu ve hizmetler, ödeme kayıtları ile ürün ve stok hareketleri yabancı anahtarlarla bağlanır. Birleşik birincil anahtarlar `personel_hizmet (personel_id, hizmet_id)`, `calisma_saati (personel_id, haftanin_gunu)` ve `randevu_hizmet (randevu_id, hizmet_id)` tablolarında bulunur. Aktif randevularda müşteri ve personel çakışmalarını `btree_gist` ile tanımlanan `EXCLUDE` kısıtları engeller. Zorunlu 13 metin alanının `CHECK` kısıtları yalnızca boşluk karakterlerinden oluşan değerleri reddeder.

### Tam ve ayrık kalıtım

`kisi` üst tipi ad, soyad, telefon ve kişi türünü tutar. `musteri` ve `personel` alt tipleri, `kisi_id` alanını hem birincil anahtar hem de `kisi` tablosuna yabancı anahtar olarak kullanır. Her kişi, türüne uygun **tam olarak bir** alt tipte yer alır. Oluşturma fonksiyonları üst ve alt tip kayıtlarını aynı işlemde ekler. Ertelenmiş tetikleyiciler, kalıtımın işlem sonunda tutarlı olmasını sağlar.

### Altı normal PostgreSQL fonksiyonu

| Fonksiyon | Görevi |
| --- | --- |
| `musteri_ekle()` | Ortak kişi kaydını ve müşteri alt tipini birlikte oluşturur. |
| `personel_ekle()` | Ortak kişi kaydını ve personel alt tipini birlikte oluşturur. |
| `randevu_olustur()` | Randevuyu ve seçilen hizmetleri tek işlemde kaydeder. |
| `randevu_toplam_tutar()` | Randevudaki kayıtlı hizmet fiyatlarını toplar. |
| `randevu_toplam_sure()` | Randevudaki kayıtlı hizmet sürelerini dakika cinsinden toplar. |
| `odeme_bekleyenler()` | Tamamlanmış, ödemesi alınmamış randevuları kayıtlı tutarlarıyla listeler. |

### Tetikleyicilerin görevleri

- Kalıtım kurallarını, değişmez alanları ve sabit referans kayıtlarını korur.
- Personelin çalışma aralıklarını, uzmanlıklarını ve randevu durum geçişlerini denetler. Randevu hizmetinin fiyat ve süre bilgilerini kaydedildiği anda saklar.
- Tamamlanmış randevuda ödeme tutarını kayıtlı hizmetlerden hesaplar, ödeme zamanını belirler ve izin verilen güncellemeleri sınırlar.
- Stok hareketlerini denetler, ürün bakiyesini atomik günceller ve işlem sonunda stok tutarlılığını kontrol eder.

Backend veritabanı oturumunu `READ COMMITTED` işlem izolasyonu ve `Europe/Istanbul` saat dilimiyle açar. Başarılı işlemde `COMMIT`, hata halinde `ROLLBACK` uygulanır.

## Uygulama modülleri

| Modül | İşlev |
| --- | --- |
| Genel Bakış | Günlük randevular, müşteri ve çalışan sayıları, bekleyen ödemeler ve güncel stok özeti |
| Müşteriler | Müşteri arama ve yönetimi, müşteri notları |
| Personel | Personel, roller, hizmet uzmanlıkları ve haftalık çalışma saatleri |
| Hizmetler | Hizmet kategorileri, tarifeler, süreler ve aktiflik durumu |
| Randevular | Arama, takvim filtreleri, çok hizmetli randevu, yeniden planlama, iptal ve tamamlama |
| Ödemeler | Ödeme bekleyen randevular, ödeme alma, ödeme geçmişi ve yöntem değişikliği |
| Ürünler | Ürünler, ürün kategorileri, tedarikçiler, stok görüntüleme ve ürünün aktiflik durumu |
| Stok Hareketleri | Onaylı stok giriş ve çıkışları, hareket geçmişi, arama ve filtreler |

## Yerel kurulum

Komutları bu README’nin bulunduğu `kadin_kuaforu/` dizininden çalıştırın. PostgreSQL 18 sunucusu, `psql` istemcisi ve Python 3 gerekir. Temiz kurulum PostgreSQL 18.7 ile doğrulandı.

### 1. PostgreSQL ve örnek veriler

Aşağıdaki komutları yeni bir kurulumda, yerel PostgreSQL yönetici hesabıyla çalıştırın. PostgreSQL’in varsayılan portu `5432`’dir. Kurulum SQL dosyasını boş veritabanında bir kez çalıştırın. Kullanıma hazır bir `kadin_kuaforu` veritabanınız varsa bağlantı ayarları adımına geçin.

```sh
psql -X -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE kadin_kuaforu ENCODING 'UTF8' TEMPLATE template0;"
psql -X -h 127.0.0.1 -U postgres -d kadin_kuaforu -v ON_ERROR_STOP=1 \
  -f database/kuafor.sql
```

Kurulum dosyası, şema nesneleriyle birlikte örnek müşteri, personel, hizmet, randevu, ödeme, ürün ve stok hareketi kayıtlarını ekler. `kuafor_app_db` adlı uygulama yetki rolünü de kurar.

### 2. Uygulama rolü ve bağlantı ayarları

Yeni PostgreSQL kurulumunuzda `kuafor_backend` giriş rolünü oluşturun ve parolayı `psql` isteminin içinde girin.

```sh
psql -X -h 127.0.0.1 -U postgres -d kadin_kuaforu -v ON_ERROR_STOP=1 \
  -c 'CREATE ROLE kuafor_backend LOGIN IN ROLE kuafor_app_db;'
psql -X -h 127.0.0.1 -U postgres -d kadin_kuaforu -v ON_ERROR_STOP=1 \
  -c '\password kuafor_backend'
```

`kuafor_backend` rolü zaten varsa mevcut üyeliğini ve bağlantı ayarlarını kullanın. Backend sınırlı yetkili `kuafor_backend` rolünü kullanır. `backend/.env` dosyasını aşağıdaki alanlarla yerelde oluşturun.

```dotenv
PGHOST=127.0.0.1
PGPORT=5432
PGDATABASE=kadin_kuaforu
PGUSER=kuafor_backend
PGPASSWORD=
```

`PGPASSWORD` değerini yalnızca yerel `backend/.env` dosyanıza girin. PostgreSQL başka bir portta çalışıyorsa `psql` komutlarına `-p` ile portu verin ve `PGPORT` değerini güncelleyin.

### 3. Bağımlılıklar ve çalıştırma

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

FastAPI, paneli ve API’yi aynı yerel adreste sunar. İkinci bir terminalden bağlantıyı `curl --fail http://127.0.0.1:8000/api/health` ile doğrulayabilirsiniz. Başarılı yanıtta veritabanı adı, oturum kullanıcısı, işlem izolasyonu ve saat dilimi görünür. [Yönetim paneli](http://127.0.0.1:8000/)

## API dokümantasyonu

Uygulama **67 API işlemi** sunar. Uygulama çalışırken uç noktaların istek ve yanıt şemalarını Swagger UI ve OpenAPI üzerinden inceleyebilirsiniz. [Swagger UI](http://127.0.0.1:8000/docs) · [OpenAPI JSON](http://127.0.0.1:8000/openapi.json)

## Nihai test sonuçları

| Denetim | Sonuç |
| --- | --- |
| API | 67/67 işlem beklenen HTTP yanıtını verdi. |
| Frontend | 8/8 modül gerçek Chrome oturumunda PostgreSQL’e bağlı olarak doğrulandı. Görünüm 320–1440 piksel aralığında kontrol edildi. |
| Normal PostgreSQL fonksiyonları | 6/6 fonksiyonun gerçek API isteklerindeki kullanımı çağrı sayaçlarıyla doğrulandı. |
| İş kuralları | 30/30 kural uygun olarak değerlendirildi. |
| Gecikmeli yanıtlar | 12/12 regresyon senaryosu başarılı oldu. Yeni müşteri taslağı gecikmeli kayıt yanıtından sonra korundu. |

Nihai teknik denetimde yazma testleri izole PostgreSQL ortamında yürütüldü. Canlı veritabanındaki 18 tablonun kayıt özetleri o denetimin öncesiyle eşleşti.

Temiz kurulum kontrolünde örnek veriler yüklendi. Panel, Swagger UI, `/api/health` ve sekiz modülün ana okuma uç noktası HTTP 200 döndürdü. OpenAPI çıktısında 67 işlem sayıldı.
