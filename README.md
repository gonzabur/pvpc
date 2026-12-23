# PVPC hoy y mañana

Web estática con el precio PVPC de la luz en España hora a hora (hoy y, cuando se publica, mañana).

Web publicada: https://gonzabur.github.io/pvpc/

- Datos: REE (`apidatos.ree.es`, serie PVPC 1001), sin token, en €/kWh. Sin dependencias ni build.
- Archivos: `index.html` (interfaz), `pvpc.js` (lógica pura), `test.mjs` (`node test.mjs`).
- Local: `python3 -m http.server 8000` y abrir `http://localhost:8000/`. Publicar: GitHub Pages desde la raíz.
- Mañana: oficial sobre las 20:15; antes, estimación = spot de mañana + (PVPC − spot) de hace 7 días (si hay un festivo de por medio, de un día reciente del mismo tipo: laborable o todo valle).
- Simulación de otro día: `?fecha=AAAA-MM-DD`.
- Subir `VERSION` en `pvpc.js` (se ve en el pie) en cada cambio publicado, y con ella el `?v=` del import de `pvpc.js` en `index.html` (evita mezclar versiones en caché).
- Instalable en el móvil (iPhone/Android): `icon.svg` + `icon-*.png` + `manifest.webmanifest`; sin service worker (los datos son en vivo).
- Franjas de peaje 2.0TD (valle/llano/punta) como zonas de color; solo festivos nacionales de fecha fija (`FESTIVOS` en `pvpc.js`).
- Calculadora de carga del coche (tarjeta plegable): coste con IVA e impuesto eléctrico, hora de inicio más barata; recuerda los datos del coche en `localStorage`.
- Botón de aspecto (arriba a la derecha): sigue al sistema o fuerza el tema opuesto; guardado en `localStorage` (`pvpc-tema`).
- Sol (Open-Meteo, sin clave): la primera vez pide la población (`pvpc-casa`, solo en el dispositivo) y muestra iconos de tiempo por hora, el sol en la calculadora de carga y una tarjeta de producción estimada (kWh/m² × kWp × 80 %; kWp en `pvpc-placas`). Si la previsión falla, todo lo solar se oculta.
