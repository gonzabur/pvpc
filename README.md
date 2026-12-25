# PVPC hoy y mañana

Web estática con el precio PVPC de la luz en España hora a hora (hoy y, cuando se publica, mañana).

Web publicada: https://gonzabur.github.io/pvpc/

- Datos: REE (`apidatos.ree.es`, serie PVPC 1001), sin token, en €/kWh. Sin dependencias ni build.
- Archivos: `index.html` (interfaz), `pvpc.js` (lógica pura), `test.mjs` (`node test.mjs`), `test-datos.json` (30 días reales de REE para las pruebas; la web no lo usa).
- Local: `python3 -m http.server 8000` y abrir `http://localhost:8000/`. Publicar: GitHub Pages desde la raíz.
- Se piden 28 días de una vez: sirven para la estimación, para medir su error y para «Últimos 28 días». Los últimos datos se guardan en `localStorage` (`pvpc-datos`): la app abre al instante y avisa si REE no responde.
- Mañana: oficial sobre las 20:15; antes, estimación (`estimate`): PVPC de los 3 últimos días del mismo tipo (pesos 50/30/20) + cambio del spot × `spotShare` (parte del spot que llega al PVPC, por regresión de 21 días). Error medio medido con datos de REE: 1,4 cént/kWh en ago-nov 2026 y 0,8 en diciembre, frente a 2,2 y 2,1 del método anterior (spot + diferencia de hace 7 días). La web enseña el error de los últimos 7 días.
- Franja de hoy y mañana: se recorre con el dedo, el ratón o las flechas. Todos los precios en pantalla llevan impuestos (`TAX`); los cálculos internos, no.
- «¿Cuándo lo pongo?» (tarjeta plegable): hora más barata para cada aparato dentro del horario elegido; duración y consumo editables (`pvpc-aparatos`, valores de partida en `APPS`). La franja puede cruzar la medianoche.
- Recomendaciones (`bestStart`): por menos de 3 céntimos o del 2 % no se manda esperar. Antes de las 13:00 el coche se compara con el precio habitual (`typical`) y, si suele salir más barato, aconseja esperar a los precios de mañana.
- Simulación de otro día: `?fecha=AAAA-MM-DD`.
- Subir `VERSION` en `pvpc.js` (se ve en el pie) en cada cambio publicado, y con ella el `?v=` del import de `pvpc.js` en `index.html` (evita mezclar versiones en caché).
- Instalable en el móvil (iPhone/Android): `icon.svg` + `icon-*.png` + `manifest.webmanifest`; sin service worker (los datos son en vivo).
- Franjas de peaje 2.0TD (valle/llano/punta) como zonas de color; solo festivos nacionales de fecha fija (`FESTIVOS` en `pvpc.js`).
- Calculadora de carga del coche (tarjeta plegable): lo más barato contando las placas, evento de calendario (`.ics`), coste con IVA e impuesto eléctrico, hora de inicio más barata; recuerda los datos del coche en `localStorage`.
- Botón de aspecto (arriba a la derecha): sigue al sistema o fuerza el tema opuesto; guardado en `localStorage` (`pvpc-tema`).
- Sol (Open-Meteo, sin clave): la primera vez pide la población (`pvpc-casa`, solo en el dispositivo) y muestra iconos de tiempo por hora, el sol en la calculadora de carga y una tarjeta de producción estimada, con el tiempo de cada hora (kWh/m² × kWp × 80 %; kWp en `pvpc-placas`). Solo cuenta el sol que sobra tras el consumo de la casa (`pvpc-consumo`) y, si hay compensación (`pvpc-compensa`), usarlo cuesta el spot de esa hora. Si la previsión falla, todo lo solar se oculta.
