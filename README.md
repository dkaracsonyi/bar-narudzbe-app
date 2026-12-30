# Bar Narudžbe

Gosti skeniraju QR kod na stolu, biraju iz cjenika i naručuju. Konobar na računalu vidi svaku narudžbu i stol s kojeg je stigla.

## Instalacija (Windows)

Ovo vrijedi za Windows 10 i 11 (64-bitni). Za Windows 7 pogledajte [odjeljak niže](#windows-7). Windows XP i Vista nisu podržani.

1. [Preuzmite instalaciju](https://github.com/dkaracsonyi/bar-narudzbe-app/releases/latest/download/Bar-Narudzbe-instalacija.exe) i pokrenite je. Program nije digitalno potpisan pa Windows prikaže upozorenje: odaberite **Dodatne informacije → Svejedno pokreni**.
2. U aplikaciji otvorite **Postavke → Preuzmi Tailscale**, instalirajte ga i prijavite se, na primjer Google računom. Besplatan je.
3. Vratite se u **Postavke** i pritisnite **Uključi internetsko naručivanje**. Ako se otvori stranica Tailscale, potvrdite. Aplikacija zatim sama nastavlja.

To se radi samo jednom. Gosti ne trebaju ništa instalirati ni potvrđivati.

## Windows 7

1. Na računalu mora biti instaliran **Service Pack 1**.
2. [Preuzmite instalaciju za Windows 7](https://github.com/dkaracsonyi/bar-narudzbe-app/releases/latest/download/Bar-Narudzbe-instalacija-Windows-7.exe) i pokrenite je.
   Ako je disk C pun, umjesto toga [preuzmite verziju bez instalacije](https://github.com/dkaracsonyi/bar-narudzbe-app/releases/latest/download/Bar-Narudzbe-Windows-7-bez-instalacije.zip) na drugi disk, kliknite je desnom tipkom, odaberite **Izdvoji sve** i pokrenite **Bar Narudzbe**. Svi podaci su u mapi **Podaci** pokraj programa: nemojte je brisati. Za novu verziju zatvorite aplikaciju i izdvojite novu datoteku preko stare. Tailscale se i dalje instalira na disk C.
3. **Postavke → Preuzmi Tailscale** preuzima verziju 1.44.3, zadnju za Windows 7. Dalje je sve isto.

Windows 7, ta verzija Tailscalea i dio aplikacije koji radi na njemu više ne dobivaju sigurnosne ispravke. Ako je moguće, koristite novije računalo. Tu verziju nismo mogli isprobati na pravom računalu s Windowsima 7.

## Prva večer

1. **Tlocrt**: odaberite kat, dodajte stolove, povucite ih na mjesto i dajte im imena.
2. **Cjenik**: dodajte artikle. Na mobitelima se pojavljuju odmah.
3. **Postavke**: upišite ime bara.
4. **Tlocrt → Ispiši sve QR kodove**: odaberite mali printer za račune (papir 80 ili 58 mm) ili obični A4. Na listiću s malog printera su samo QR kod i „Naruči online“, a po želji i ime stola. To napravite na kraju, jer kodovi sadrže internetsku adresu ovog računala. Spremljeni PDF možete isprintati s bilo kojeg računala, ali izradite ga na računalu u baru.
5. Naručite nešto svojim mobitelom, s isključenim Wi-Fijem, da provjerite radi li sve.

## Narudžbe i pozivi

- **Stižem** (nije obavezno): gost na mobitelu vidi da je konobar na putu. **Gotovo** uklanja narudžbu s popisa.
- **Otkaži** uklanja lažnu ili pogrešnu narudžbu. Ona se ne računa u promet.
- Gost koji ponovno skenira kod vidi svoju zadnju narudžbu i može iz nje dodati pojedina pića. Pamti je samo njegov mobitel, 12 sati, i radi i za drugim stolom.
- Gosti mogu i pozvati konobara ili zatražiti račun. Pozivi čekaju u istom redu kao narudžbe i rade i kad su narudžbe pauzirane.

## Katovi

- Iznad tlocrta odaberite **Prizemlje** ili **1. kat**. Svaki kat ima svoj nacrt. **Dodaj kat** i **Uredi kat** služe za terasu, galeriju, drugo ime ili drugu boju.
- Stol premještate na drugi kat tako da ga kliknete i desno promijenite **Kat**. Njegov QR kod ostaje isti.
- Kad stolovi postoje na više katova, svaka narudžba i obavijest nosi ime i boju kata. Klik na kat u narudžbi pokazuje stol na tlocrtu, a broj uz ime kata koliko narudžbi ondje čeka.

## Boje

U **Postavke → Boje** birate boje pozadine, kartica, gumba, stolova i bljeska. **Vrati** vraća početnu boju. Izgled za goste se ne mijenja.

## Uvoz cjenika iz blagajne

1. U programu blagajne izvezite popis artikala kao **CSV** ili **Excel** (često pod Artikli, Šifrarnik ili Izvještaji).
2. U aplikaciji otvorite **Cjenik → Uvezi cjenik**.
3. Odaberite CSV datoteku ili u Excelu kopirajte ćelije i zalijepite ih.
4. Provjerite stupce i pritisnite **Uvezi**.

Novi artikli se dodaju, a postojećima (po imenu) mijenja se cijena. Ništa se ne briše, pa uvoz možete ponoviti nakon svake promjene cijena.

## Promet i sigurnosna kopija

- **Promet** po danima zbraja gotove narudžbe, bez imena gostiju. Dan traje do 6 ujutro. Ne zamjenjuje blagajnu ni račune.
- **Postavke → Sigurnosna kopija** sprema katove, stolove, QR kodove, cjenik, boje i promet. Na novom računalu isprintani kodovi rade samo ako i internetska adresa ostane ista; inače ih ponovno isprintajte.

## Obavijesti o novim narudžbama

U **Postavkama** možete zasebno uključiti ili isključiti:

- **Obavijest na zaslonu**: ostaje iznad drugih programa dok je ne kliknete. Klik otvara narudžbe.
- **Bljesak zaslona**: cijeli zaslon tri puta polako zasvijetli.
- **Zvučni signal**.

Gumb **Isprobaj** pokazuje kako izgledaju.

## Dobro je znati

- Gosti mogu naručivati samo dok je aplikacija otvorena, a računalo uključeno i spojeno na internet. Narudžbe na čekanju ostaju spremljene i nakon zatvaranja.
- Novoj internetskoj adresi ponekad treba do 10 minuta da proradi. Postavke pokazuju kad je spremna.
- Prijava u Tailscale obično istječe nakon 180 dana. Da se to ne dogodi, na [popisu računala](https://login.tailscale.com/admin/machines) za ovo računalo odaberite **Disable key expiry**.
- Ako se računalo zamijeni, promijenit će se i adresa pa QR kodove treba ponovno isprintati.
- Bez interneta: **Postavke → Napredno → Samo preko Wi-Fija u baru**. Mobiteli tada prvi put prikažu sigurnosno upozorenje.

## Sigurnost

- **Konobarski dio ne postoji na internetu.** Postoji samo u prozoru aplikacije. Mobitel može pročitati cjenik, poslati narudžbu, pozvati konobara i vidjeti stanje svojih narudžbi, i ništa drugo.
- Veza je uvijek šifrirana (HTTPS). Promet prolazi kroz Tailscale, ali se dešifrira tek na računalu u baru.
- Kod svakog stola je nasumičan i ne može se pogoditi. Ako netko naručuje pomoću fotografije koda, odaberite **Zamijeni QR kod**.
- Cijene uvijek dolaze iz cjenika u baru, nikad s mobitela. Broj narudžbi i zahtjeva je ograničen.
- Imena gostiju brišu se dan nakon što je narudžba gotova.

Nijedan program nije potpuno neprobojan. Tko god može koristiti računalo u baru, može koristiti i konobarski dio, zato zaključavajte zaslon. Tko ima važeći QR kod, može poslati lažnu narudžbu. Redovito ažurirajte Windows.

## Za programere

Potreban je [Node.js](https://nodejs.org) 22 ili noviji.

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

```bash
npm run dist
```

`npm run dist` izrađuje instalaciju u mapi `dist/`, a `npm run dist:win7` onu za Windows 7 u mapi `dist-win7/`. `npm run test:e2e` pokreće pravu aplikaciju i simulirani mobitel; potreban je Playwright.

| Datoteka | Uloga |
| --- | --- |
| `src/main/server.js` | Jedini dio koji mobiteli mogu dosegnuti |
| `src/main/store.js` | Podaci i pravila |
| `src/main/tunnel.js` | Internetska adresa (Tailscale Funnel) |
| `src/main/main.js` | Prozor i radnje konobara |
| `src/admin`, `src/customer` | Sučelje za konobara i goste |
