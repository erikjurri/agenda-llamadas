# 8. Eventos

Un evento es un tipo de llamada con su enlace: «Llamada de diagnóstico» en `/reservar/diagnostico`, «Mentoría» en `/reservar/mentoria`, «Llamada de bienvenida» para quien ya compró. Puede haber todos los que quieras, cada uno con su duración, sus horas, sus preguntas, sus correos, su color y las personas que lo atienden.

Se crean y se editan en Panel › **Eventos**. «Nuevo evento» abre el editor vacío; «Duplicar» copia uno entero (preguntas y correos incluidos) con el enlace `<enlace>-copia` y apagado, para cambiarlo antes de abrirlo. Los cambios se ven en la página de reservar en cuanto se guardan, también en las páginas que ya estaban abiertas.

## Lo básico

| Campo | Qué hace | De serie |
|---|---|---|
| Nombre del evento | Sale arriba de la página y en los correos (`{{evento}}`). | |
| Enlace | La última parte de la dirección: minúsculas, números y guiones. Se rellena solo a partir del nombre. Cambiarlo rompe los enlaces que ya hayas compartido. | |
| Quién ofrece la llamada | Encima del nombre: tu marca o «Equipo de…» (`{{anfitrion}}`). | |
| Foto o logo | La dirección de una imagen (`https://…` o `/logo.png` de tu web). Sale redonda, a la izquierda. | |
| Descripción | Para qué es la llamada y qué se lleva la persona. Una línea en blanco separa párrafos. | |
| Color | El de los días, las horas, los botones y los enlaces de los correos. Vacío: el de la plantilla. | |
| Acepta reservas | Apagado, la página dice «Este evento no acepta reservas ahora mismo». Las reservas que ya tiene siguen igual. | Sí |

## Horas y reglas

| Campo | Qué hace | De serie |
|---|---|---|
| Duración | Minutos de la llamada, de 5 a 480. | 30 |
| Empieza una cada | Cada cuántos minutos sale una hora. Con 45 de duración y 30 aquí: 10:00, 10:30, 11:00… Vacío: cada duración. | Vacío |
| Antelación mínima | Nadie puede reservar para dentro de menos tiempo (en horas en el panel). | 1 hora |
| Días hacia delante | Cuántos días se pueden reservar desde ahora. En la agenda de un webinar o un lanzamiento, 3: las llamadas caen el día del directo y los tres siguientes, y los huecos de más del equipo quedan de reserva. | 14 |
| Si se llenan, hasta (días) | Cuando en los días hacia delante caben menos de 6 llamadas más, se abre el día siguiente, y así hasta este número (como mucho 365). Vacío: no se abre ninguno más. | Vacío |
| Margen antes / después | Tiempo libre que necesita la persona antes y después de cada llamada. Se aplica frente a sus citas de Google y frente a sus otras llamadas. | 0 |
| Máximo de llamadas al día | De este evento, sumando a todo el equipo. Vacío: sin máximo. El máximo de cada persona va en Equipo. | Vacío |
| Reparto entre el equipo | «Equilibrado»: a quien menos llamadas de este evento tiene por venir. «Al azar»: entre quien está libre. | Al azar |
| Zona horaria del evento | La de tu negocio: la de la rejilla de horas, los correos al equipo y el máximo por día. Quien reserva ve las horas en la suya. | Europe/Madrid |
| Abre el / Cierra el | Para un lanzamiento o una temporada: fuera de esas fechas no se ofrece ninguna hora. | Vacío |

## Formulario

| Campo | Qué hace | De serie |
|---|---|---|
| Dónde es la llamada | Google Meet (una sala por llamada), un enlace fijo (Zoom, Teams…), por teléfono (la persona del equipo llama al número que dejan) o en persona (una dirección). | Google Meet |
| Teléfono en el formulario | Obligatorio, opcional o no se pide. Va con el prefijo del país, que sale elegido según la zona de quien reserva; si el suyo no está en la lista, elige «Otro país» y lo escribe entero. | Obligatorio |
| Una llamada por persona | Si alguien reserva otra hora de este evento, se cancela la que tenía por venir (y su evento de Google). Es la misma persona si coinciden el correo y, además, el teléfono o el nombre de pila. | Sí |
| Preguntas | Las del formulario: [09-preguntas.md](09-preguntas.md). | Ninguna |

Nombre y correo se piden siempre.

## Al reservar

| Campo | Qué hace |
|---|---|
| Texto de la confirmación | Debajo de «Llamada confirmada»: qué preparar, qué tener a mano. |
| Llevar a otra página al reservar | Tu página de gracias, para medir la conversión. La agenda manda allí a la persona con `?evento=…&inicio=…&zona=…` ([07-incrustar.md](07-incrustar.md#después-de-reservar)). |
| Título en Google Calendar | El del evento en el calendario de la persona del equipo y en la invitación. Admite `{{evento}}` y `{{nombre}}`. De serie, «{{evento}} · {{nombre}}». |
| Google invita a quien reserva | Le llega la invitación de Google Calendar (con el Meet) y los avisos de cambios. Apagado, solo le llegan los correos de la agenda. |

## Quién lo atiende

Las personas del equipo que reciben llamadas de este evento. Una persona puede atender varios eventos: sus llamadas de todos ocupan sus horas, y nunca se le dan dos que se pisen. Se marca también desde Equipo › la persona › «Qué eventos atiende».

## Correos

Los diez correos del evento, con su vista previa: [05-correos.md](05-correos.md).

## Ponerlo en tu web

El enlace, el código para React y el código para cualquier otra web, listos para copiar: [07-incrustar.md](07-incrustar.md).

## Borrar

Un evento sin reservas se borra. Uno con reservas se apaga: deja de aceptar reservas, desaparece de la página y conserva su historial en el panel.
