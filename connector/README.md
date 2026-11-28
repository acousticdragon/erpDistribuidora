# Scale Connector

Servicio local que conecta una balanza con el ERP. Va en la PC que está conectada físicamente a la balanza (RS232, USB o red).

1. En el ERP: **Dispositivos → Nuevo → Balanza**, protocolo `SIMULADOR` (o el adaptador de fabricante cuando exista). Copiar la clave que se muestra **una sola vez**.
2. Copiar `config.example.json` a `config.json` y pegar la clave.
3. `node connector.js` (Node 20 o superior; sin dependencias).
4. En el ERP, **Probar comunicación** debe dar "EN LÍNEA".

El conector envía la lectura (peso neto, tara, estable/inestable, estado) y descarga los PLU/precios para cargarlos en la balanza. El ERP no acepta lecturas viejas, inestables ni de peso cero o negativo.

## Agregar un modelo nuevo
Crear `adapters/<nombre>.js` que devuelva `{ read(), sendPlu(items) }` con el formato normalizado y registrarlo en `adapters/index.js`.
Los adaptadores de **KRETZ** (Report, Report Pro, AILA, Aura) y **Systel CuoraMax** todavía no están escritos: requieren el modelo/firmware exacto y el protocolo oficial del fabricante.

En Windows se puede dejar corriendo como servicio con el Programador de tareas ("al iniciar el sistema") o con NSSM.
