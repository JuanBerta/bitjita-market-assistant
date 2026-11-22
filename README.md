# BitJita Market Assistant (Electron)

Ayudante de mercado no oficial para **BitCraft** que usa los datos de [BitJita](https://bitjita.com).
Es la versión Electron de la aplicación Python/Tkinter *BitJita Market Assistant v4.0.0* (autor original: Aron):
misma lógica y mismos resultados, con una interfaz nueva y un proyecto pensado para mantenerse.

*Unofficial BitCraft market helper that uses BitJita data — Electron port of the Python/Tkinter v4.0.0 app.*

## Funciones / Features

| Pestaña | Qué hace |
| --- | --- |
| **Shopping List** | Lista de compras (con sets de armadura). Calcula el plan *Cheapest*, *Nearest* o *Balanced* con la ruta óptima entre mercados, o un **Plan Buy Orders** con precios sugeridos (compra actual máxima o promedios 24h/7d/30d). |
| **Item Search** | Órdenes de venta por ítem, tipo, región, rareza y tier, ordenadas por precio, distancia o ambos. Clic derecho → *Add to Shopping List*. |
| **Deals** | Oportunidades de arbitraje de BitJita con filtros, Est. TP y % de inventario. Se cargan al abrir la pestaña. |
| **Items** | Inventario, almacenes y banco de un jugador, con filtros. |
| **Settings** | Tres ubicaciones de inicio (reclamo + región) y filtro de área de la lista de compras. |

Extras de la Shopping List: la lista se guarda entre sesiones, el plan muestra rareza y tier, los ítems no disponibles quedan listados en un panel y el botón *Copy plan* copia el plan como texto.

Escritura inteligente / Smart typing (Shopping List): `t3 leather shirt`, `5x uncommon rough cloth`, `mythic hairstyle x2` — tier, rareza y cantidad se reconocen solos. Sets completos: `t3 leather set`, `t4 woven set`, `plated set` (o usa la tarjeta *Add a whole gear set*: tipo Leather / Woven / Metal armor, tier, piezas con casillas).

Atajos: `Shift+Tab` alterna entre *Shopping List* e *Item Search*. Doble clic en una fila abre la página del ítem en BitJita.

## Usar / Run

Requisitos: [Node.js](https://nodejs.org) 20 o superior.

```bash
npm install
npm start          # abre la aplicación
npm test           # pruebas unitarias
npm run dist       # instalador + portable de Windows en dist/ (ejecutar en Windows)
npm run pack       # solo la carpeta desempaquetada, para probar el empaquetado
```

La configuración se guarda en la carpeta de datos de la aplicación (`%APPDATA%\BitJita Market Assistant\config.json`).
La primera vez se **importa automáticamente** la de la versión Python
(`%LOCALAPPDATA%\BitJita Market Assistant\config.json`): jugador y ubicaciones de inicio.

## Estructura / Layout

```
main.js              proceso principal: ventana, protocolo app://, IPC
preload.cjs          único puente entre la interfaz y el proceso principal (window.api)
src/core/            lógica (corre en Node): API de BitJita, reclamos, mercado, optimizador, ofertas, inventario
src/shared/          código puro usado por ambos lados: distancias Small Hex, formato numérico, regiones, filtros de Deals
src/renderer/        interfaz (HTML + ES modules, sin bundler): ui.js, context.js, app.js y tabs/
test/                pruebas (node:test) con valores de referencia del programa Python
build/icon.png       ícono de la aplicación
```

Decisiones de diseño:

- Toda la lógica y las peticiones de red están en el proceso principal; la interfaz solo recibe resultados por IPC
  (`contextIsolation`, `sandbox`, CSP estricta, sin acceso a `file://`).
- El portado es fiel: cálculo de distancia/TP, formato de números (redondeo half-even de Python), optimizador
  (Held-Karp hasta 14 paradas, modos Cheapest/Nearest/Balanced), caches y descubrimiento del endpoint de la API. Se comprobó contra el
  código Python original con datos grabados de la API y ~7 400 casos aleatorios: resultados idénticos.
- La interfaz no tiene dependencias ni paso de compilación: editar un archivo en `src/renderer/` y reiniciar.

## Diferencias con la versión Python / Differences

1. **Vault / Bank**: las colecciones (peinados, etc.) ahora muestran su propio nombre. La versión Python buscaba su id
   en el catálogo de ítems y podía mostrar un ítem sin relación. Se muestran como tipo `Collectible`.
2. Se quitó el ajuste *Price / Travel Balance*: el programa original no lo usaba al optimizar.
3. *Deals* y *Items* cargan datos automáticamente la primera vez que se abre la pestaña.
4. La lista de compras usa dos columnas y el plan se puede cambiar (*Cheapest/Nearest/Balanced*) sin recalcular.

## Actualización BitCraft 1.0 / Server update

- Regiones nuevas (p. ej. *Zephyra R19* ahora es *Veska R19*): las ubicaciones de inicio guardadas se
  re-resuelven al arrancar siguiendo el id de región (Rxx), se refrescan sus coordenadas y, si el reclamo
  ya no existe, se descartan las coordenadas viejas y se avisa.
- Nueva rareza **Mythic** en los filtros. Ya no hay ubicación de inicio por defecto: elígela en *Settings*.

## Licencia / License

MIT. El código original es de Aron; ver `LICENSE`. Este proyecto no está afiliado a BitCraft ni a BitJita.
