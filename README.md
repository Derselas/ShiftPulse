# ShiftPulse

Aplicație web pentru planificarea turelor medicale (Next.js App Router + Tailwind CSS). **Fiecare utilizator lucrează privat și local, în propriul browser** (`localStorage`): fără conturi, fără server, fără ca datele să plece de pe dispozitiv.

**Link public:** <https://derselas.github.io/ShiftPulse/>

> Versiunea curentă apare în subsolul aplicației (ex. `v1.1.14`) și crește automat la fiecare commit.

---

## Cuprins

1. [Ce poate face aplicația](#ce-poate-face-aplicația)
2. [Instrucțiuni de folosire](#instrucțiuni-de-folosire)
3. [Codurile de tură](#codurile-de-tură)
4. [Reguli de odihnă](#reguli-de-odihnă)
5. [Formate de lucru și rotații](#formate-de-lucru-și-rotații)
6. [Ore suplimentare și compensatorii](#ore-suplimentare-și-compensatorii)
7. [Sărbători și weekend](#sărbători-și-weekend)
8. [Completarea normei](#completarea-normei)
9. [Export, import și backup](#export-import-și-backup)
10. [Tipărire](#tipărire)
11. [Pentru dezvoltatori](#pentru-dezvoltatori)
12. [Limite cunoscute](#limite-cunoscute)

---

## Ce poate face aplicația

- **Generare automată** a turelor (zeci de milisecunde; încearcă mai multe ordini ale personalului și o păstrează pe cea mai bună).
- **Categorii de personal** (asistenți, infirmieri, brancardieri, îngrijitoare etc.), fiecare cu formatul și regulile ei: ture de 12h (Z/N), 8h (T1/T2/T3), T1 + T2 etc.
- **Puncte de lucru** (Punct A, Punct B) în aceeași categorie, cu acoperire proprie; persoana e fixă într-un punct pe luna respectivă.
- **Formate individuale** per persoană (tabul „Personal”), cu aceleași reguli ca la categorii.
- **Rotații stricte**: T1/T2/T3 pe săptămână, Z Z liber liber, sau Zi Noapte liber liber.
- **Ore suplimentare** pentru Z lucrat în weekend/sărbători de persoanele pe T1, cu zile libere compensatorii (R).
- **Norma lunară** ajustată automat la concedii (`C`), concediu medical (`BO`), concediu fără plată (`CFP`) și compensatorii (`R`). O persoană în BO sau CFP toată luna are norma 0 și nu primește ture.
- **Calcul exact pe minute** al orelor de weekend și sărbători legale din România (inclusiv noaptea 31 decembrie → 1 ianuarie și trecerea între luni), cu echilibrare între persoane pe două luni.
- **Buton „Completează norma”** pentru persoanele rămase sub normă.
- **Fixarea turelor (📌)**: o tură fixată rămâne neschimbată la „Generează” și la „Completează norma”; restul programului se reface în jurul ei.
- **Drag-and-drop** pentru ture și pentru personal; butoane ↑ ↓ pentru telefon/tabletă.
- **Undo / Redo**, versiuni salvate ale programului, validări și avertismente pe celule.
- **Export**: Excel (CSV), calendar `.ics` per persoană, PDF/Tipărire A4 orizontal, backup complet JSON.
- **Legendă** subțire, extensibilă, cu explicațiile fiecărui tip de program.
- **Identitate**: nume ShiftPulse, icoană de aplicație (instalabilă ca aplicație pe telefon).

---

## Instrucțiuni de folosire

### 1. Prima pornire
La prima deschidere apar categorii și personal generice (Asistent 1, Infirmier 1, Brancardier 1, Îngrijitoare de curățenie 1 …). Le poți redenumi, șterge sau poți adăuga altele. Datele se salvează automat în browser.

### 2. Alege luna
Din bara de sus alegi anul și luna. Fiecare lună își are propriul program, preferințe și versiuni. Luna anterioară și cea următoare sunt luate în calcul (repaus, ore de sărbătoare, rotații).

### 3. Categorii
Butonul **Categorii** → „Adaugă” sau „Editează”:
- **Format de lucru**: 12h (Z + N), 8h în 3 schimburi (T1 + T2 + T3), 8h în 2 schimburi (T1 + T2), doar T1, doar Z etc.
- **Acoperire**: câți oameni minim și maxim pe zi, după-masă și noapte, separat pentru zile lucrătoare și weekend.
- **Opțiuni**:
  - *Repaus scurt după noapte*: o tură la 24h după noapte (excepție izolată, maxim 1 pe lună per persoană);
  - *Repaus scurt după tura de zi*: Z Z consecutiv (excepție izolată, maxim 1 pe lună per persoană);
  - *Rotație strictă* (pentru formatele care o permit);
  - *Ore suplimentare Z în sărbători* (la formatele 8h).
- **Puncte de lucru**: adaugi „Punct A”, „Punct B” etc., fiecare cu regulile și acoperirea lui (de ex. A: zi 2–3, noapte 1–2; B: doar Z, minim 1). Categoria apare ca titlu, iar punctele ca subtitluri.

### 4. Personal
Tab **Personal**:
- adaugi, redenumești, ștergi persoane;
- muți persoana într-o altă categorie sau punct de lucru (și prin drag-and-drop pe titlu/subtitlu);
- reordonezi cu **↑ ↓** sau prin tragere;
- alegi **formatul individual** (ca în categorie, Doar Z, T1, T2, T1+T2, 8h cu nopți);
- marchezi **zile indisponibile** și **zile preferate**;
- descarci **programul persoanei în `.ics`** (iconița de calendar de lângă nume), pe care îl poți importa în calendarul telefonului.

### 5. Generează programul
Apasă **✦ Generează** (pentru categoria selectată) sau **Generează tot**. Programul respectă repausul, acoperirea, indisponibilitățile și norma. Dacă rezultatul nu te mulțumește, apasă din nou: se încearcă alte combinații. Versiunile recente rămân în lista de versiuni, ca să poți reveni.

### 6. Corectează manual
- **Click pe o celulă**: în modul implicit, fiecare click trece prin Z → N → T1 → T2 → T3 → C → BO → CFP → L → R → gol. Dacă alegi o tură din selectorul de „pensulă”, click-ul pune (sau scoate) direct acea tură; „Șterge” golește celula.
- **Trage o tură** peste altă celulă ca să le muți sau să le schimbi.
- **Fixează o tură (📌):** alege „📌 Fixează” din selectarea rapidă și dă click pe o tură de lucru (Z, N, T1, T2, T3); apare un ac în colț. „Generează” și „Completează norma” nu o mută și nu o șterg, ci refac restul programului în jurul ei. Click din nou o scoate. „📌 Fixează tot” fixează tot ce vezi acum (util ca să regenerezi doar o parte), iar „Scoate fixările” le anulează. O tură fixată nu se poate muta prin drag-and-drop. Fixările sunt pe lună, se salvează în browser și intră în backup.
- Celulele cu problemă (repaus insuficient, zi indisponibilă etc.) sunt marcate; trecând mouse-ul peste ele vezi motivul.
- Sub tabel vezi acoperirea zilnică (☀ zi / ☾ noapte) și avertismentele lunii.
- **Anulează / Refă** (↶ ↷, sau `Ctrl/⌘+Z` și `Ctrl/⌘+Shift+Z`) pentru ultimele 40 de modificări; `Ctrl/⌘+S` face backup.

### 7. Verifică totalurile
La capătul fiecărui rând: **Total** ore (cu `+Xh supl.` în roșu pentru orele suplimentare), diferența față de normă (`-12h` = lipsesc 12 ore), **Nopți** făcute/ținta, **Sărb.** ore de sărbătoare/weekend. Tabul **Statistici** rezumă pe categorii.

### 8. Reguli
Tabul **Reguli** permite modificarea acoperirii și opțiunilor pentru categorie sau pentru un punct de lucru, fără să redeschizi fereastra de editare. Valorile sunt corectate automat (minimul nu poate depăși maximul).

---

## Codurile de tură

| Cod | Tură | Ore | Interval |
|---|---|---|---|
| **Z** | Zi | 12h | 07:00–19:00 |
| **N** | Noapte | 12h | 19:00–07:00 |
| **T1** | Dimineață | 8h | 07:00–15:00 |
| **T2** | După-masă | 8h | 14:00–22:00 |
| **T3** | Noapte 8h (fostul N8) | 8h | 22:00–07:00 |
| **C** | Concediu de odihnă (CO) | — | reduce norma |
| **BO** | Concediu medical (boală) | — | reduce norma, nu intră în acoperire |
| **CFP** | Concediu fără plată | — | reduce norma, nu intră în acoperire |
| **L** | Liber | — | zi liberă fixată |
| **R** | Liber compensator | — | recuperează 8h suplimentare |

---

## Reguli de odihnă

- **După noapte (N, 12h):** ziua ieșirii și următoarea sunt libere (48h). *Excepție* opțională: o singură tură la 24h după noapte, izolată.
- **Z → Z** consecutiv interzis. *Excepție* opțională: o singură pereche Z Z pe lună, izolată.
- **T2 → dimineață (T1 sau Z):** interzis (repaus sub 12h).
- **T3:** ziua următoare liberă (la rotații, nopțile T3 pot fi consecutive în aceeași săptămână).
- **C, BO, CFP, L, R:** zile de odihnă fixe, care nu se modifică la regenerare.
- Regulile se verifică și peste granița dintre luni (o noapte pe 31 influențează 1 și 2 ale lunii următoare).

---

## Formate de lucru și rotații

| Format | Cum lucrează |
|---|---|
| **12h cu noapte (Z + N)** | Z și N după acoperire, norma în ore, nopți ținta lunii și limita pe săptămână |
| **Doar Z (fără noapte)** | Rotație **Z Z liber liber**, în ciclu continuu (continuă și între luni) |
| **12h cu noapte, „Rotație strictă”** | Ciclu **Zi → Noapte → liber → liber**, în ciclu continuu, persoanele decalate (4 persoane acoperă exact 1 Z + 1 N pe zi). Ciclul dă ~6h/zi, deci norma poate ieși cu până la **±12h** (o tură) fără avertisment; peste 12h apare avertisment. Abaterile izolate (o tură în plus sau un liber în plus) se fac manual în celulă, cu repausul verificat în continuare (Z Z rămâne interzis). Pornește dezactivat; se bifează la categorie sau în tabul Reguli. Golurile lăsate de concedii, libere fixate sau zile indisponibile se umplu automat (întâi nopțile) cu persoane libere, doar dacă repausul permite. |
| **8h T1 + T2** | O săptămână dimineață (T1), o săptămână după-masă (T2), pe grupe decalate |
| **8h T1 + T2 + T3** | Rotație săptămânală T1 → T2 → T3, pe grupe decalate |
| **Doar T1** | T1 luni–vineri; weekend și sărbători doar Z suplimentar (regulă permanentă) |

La formatele 8h, weekendurile și sărbătorile se acoperă cu **Z (12h)** prin rotație între persoane, echitabil în funcție de istoricul lunilor anterioare. La persoanele cu model fix, norma nu mai e țintă rigidă (programul e dictat de rotație).

La 12h cu noapte, dacă acoperirea cerută (ex. 1 zi + 1 noapte pe zi) are nevoie de mai multe persoane decât ai, apare avertismentul „Prea puține persoane”, cu numărul minim necesar (4 la ciclul Z N liber liber, 5 fără rotație).

---

## Ore suplimentare și compensatorii

- **Z lucrat într-o zi nelucrătoare** (weekend sau sărbătoare legală) de o persoană din format 8h = **+12h suplimentare** (doar Z; T1 în weekend nu se contează).
- Orele suplimentare apar în roșu sub Total (`+12h supl.`) și **nu** sunt incluse în diferența față de normă.
- **R** pus într-o zi lucrătoare recuperează 8h din orele suplimentare acumulate; soldul se calculează pe istoricul lunilor salvate (până la 24 de luni).
- În CSV există coloana „Ore suplimentare”.

---

## Sărbători și weekend

- Sărbătorile legale din România sunt integrate (inclusiv cele mobile).
- Orele se numără **pe data calendaristică**, exact pe minute: o noapte de 19:00–07:00 de pe 31 decembrie dă 5h într-un an și 7h în celălalt.
- Echilibrarea orelor de sărbătoare se judecă pe luna curentă + luna anterioară; avertismentul „Diferență de Xh” îți arată dezechilibrul.

---

## Completarea normei

Butonul **⚖ Completează norma (n)** (n = câte persoane sunt sub normă) apare lângă „Generează”.

1. Adaugă ture persoanelor sub normă în zilele libere, **doar** unde nu încalcă repausul, indisponibilitățile, acoperirea maximă sau limita de nopți pe săptămână.
2. La formatul 12h, dacă nu mai încape nicio tură în rândul strâns, **reașază rândul persoanei** (programare dinamică) ca să încapă încă una, cu condiția să nu apară avertismente noi.
3. Nu atinge concediile, liberele, compensatoriile sau programul celorlalți; sare peste persoanele cu program fix (Z Z LL, rotații).
4. Mesajul de stare spune ce s-a făcut și câte persoane au rămas sub normă. Poți **anula** cu Undo.

**Dacă tot nu ajunge:** de multe ori e o problemă de număr de oameni. Formula: `(zi min + noapte min) × zile × 12 ÷ 180 = persoane necesare`. Pentru 2 zi + 1 noapte pe 31 de zile ai nevoie de cel puțin 7 asistenți. Altfel bifezi „repaus scurt” sau scazi acoperirea minimă.

---

## Export, import și backup

| Acțiune | Ce obții |
|---|---|
| **↓ Backup complet JSON** | Toate categoriile, personalul, lunile și versiunile (format v4; se importă și v2/v3) |
| **↑ Importă JSON** | Restaurează un backup; cere confirmare înainte să suprascrie |
| **↓ Excel (CSV)** | Tabelul lunii, cu „Punct de lucru”, concedii CO/BO/CFP și „Ore suplimentare” |
| **Iconița calendar lângă nume** | `.ics` cu turele persoanei (import în Google/Apple/Outlook Calendar) |
| **PDF / Tipărire** | Pagină A4 orizontală |

**Recomandare:** fă un backup JSON periodic. Datele trăiesc doar în browser; ștergerea datelor site-ului le șterge și pe ele.

---

## Tipărire

**PDF / Tipărire** produce o foaie **A4 orizontală** pentru spital: antet („Program de lucru”, luna, „Secția: ______”), tabelul turelor, legenda și locuri de semnătură la final. În fereastra de tipărire bifează **„Imprimare culori de fundal”** (Background graphics) dacă vrei turele colorate.

---

## Pentru dezvoltatori

### Pornire locală
```bash
npm install
npm run dev        # http://localhost:3000
npm test           # teste (Node test runner)
npm run lint
npm run typecheck
npm run build      # build static în ./out
```
Necesită Node ≥ 22.13.

### Structură
- `app/` – interfața (`components/ShiftManagerClient.tsx`, `CategoryModal.tsx`, `ShiftLegend.tsx`), `globals.css` (inclusiv stilurile de tipărire).
- `lib/` – logica pură, testabilă:
  - `generator.ts`, `rotation-generator.ts`, `rotation.ts` – generare și rotații;
  - `validator.ts`, `rest-rules.ts` – validări și reguli de odihnă;
  - `norm.ts`, `norm-fill.ts` – norma lunară și „Completează norma”;
  - `holidays.ts`, `overtime.ts` – sărbători, ore premium, ore suplimentare;
  - `groups.ts`, `staff-move.ts`, `rules-edit.ts`, `presets.ts`, `types.ts`;
  - `storage.ts` – salvare/migrare `localStorage` (schemă v4, migrare N8→T3), `ics.ts` – export calendar.
- `tests/` – testele (rulează și în CI).

### Versionare
La fiecare commit, hook-ul `.githooks/pre-commit` rulează `scripts/bump-version.mjs` și crește versiunea în `package.json`, `package-lock.json` și `lib/version.ts` (activat de `npm install` prin `prepare`). Manual: `npm run version:minor` / `version:major`.

### Publicare (GitHub Pages)
Site-ul se publică **manual** din branch-ul `gh-pages`; CI-ul (`.github/workflows/ci.yml`) doar verifică (lint, tipuri, teste, build) și nu publică nimic.

```bash
NEXT_PUBLIC_BASE_PATH=/ShiftPulse npm run build
# conținutul din ./out se copiază în branch-ul gh-pages (cu fișierul .nojekyll) și se face push
```
După push, GitHub afișează un deployment nou în 1–2 minute; reîncarcă pagina cu **Ctrl+Shift+R**.

---

## Limite cunoscute

- Drag-and-drop HTML5 nu merge pe ecrane tactile; pentru personal există butoanele ↑ ↓.
- La puncte de lucru cu foarte puțini oameni, 1–2 persoane pot rămâne sub normă; ajută „Completează norma” și excepțiile de repaus scurt.
- „Completează norma” reașază rândul doar la formatul 12h; la 8h fără rotație doar adaugă ture.
- Datele sunt doar locale: nu se sincronizează între dispozitive (folosește backup JSON).
- Starea extinsă a legendei nu se reține între sesiuni.

© 2026 Negrea Danut. Toate drepturile rezervate.
