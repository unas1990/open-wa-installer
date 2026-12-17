# OpenWA Installer + Auth Portal

Installer untuk OpenWA resmi (https://www.open-wa.org/) dengan portal login (user/pass + role) di depan dashboard.

## Fitur portal

- Login user/password dengan role `admin`, `operator`, `viewer`.
- **Satu API key OpenWA per user**, dibuat otomatis saat pertama login.
- **Setiap user punya sesi WhatsApp sendiri**: API key user di-scope ke sesi yang ditugaskan, jadi user hanya melihat sesinya sendiri.
- Admin bisa:
  - menambah/hapus user, mengatur role,
  - melihat / regenerate API key tiap user,
  - membuat sesi WhatsApp dan menetapkan pemiliknya,
  - mengizinkan atau memblokir user membuat sesi sendiri.
- User bisa melihat API key-nya sendiri, dan membuat sesi baru kalau diizinkan.
- Menu portal (**Sesi Saya**, **Key Saya**, **Kelola User**, **Semua Sesi**) juga muncul di sidebar dashboard OpenWA.
- Login ke dashboard OpenWA otomatis (cookie sesi dipertukarkan oleh portal, bukan key ditempel di browser).

## Install (Ubuntu 24)

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/unas1990/open-wa-installer.git
cd open-wa-installer
sudo bash installer/install.sh
```

Installer akan:
- Install Node 22 dan Docker
- Clone OpenWA ke `/opt/openwa` (backend port 2786, bind 127.0.0.1)
- Setup portal di `/opt/openwa-portal` (public port, default 2785), dijalankan lewat systemd
- Tidak membuat akun/password apa pun: login pertama kamu yang membuat akun admin sendiri

## Akses

- Portal login: `http://<IP-Server>:<PUBLIC_PORT>`
- Setelah login, dashboard OpenWA tampil (via proxy)
- Kelola user: `/portal/users` (admin)
- Kelola semua sesi: `/portal/sessions` (admin)
- API key root OpenWA: `/portal/api-key` (admin) atau `docker exec openwa-api cat /app/data/.api-key`

## Update

```bash
cd open-wa-installer && git pull
sudo bash installer/install.sh
```

Installer tidak menghapus data: database portal tetap di `/opt/openwa-portal/data`, data OpenWA di volume Docker.

## Catatan

- NAT: public port -> internal portal port (default 2785).
- Login pertama membuka halaman **Buat Admin Portal**: isi username dan password sendiri. Tidak ada password default.
- Data OpenWA ada di `/opt/openwa/data` (bind mount). Data portal di `/opt/openwa-portal/data`.
- Portal memakai key root hanya di server; browser tiap user memakai key user masing-masing.
