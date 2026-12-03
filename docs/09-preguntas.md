# 9. Preguntas del formulario

Cada evento tiene sus preguntas, en Panel › Eventos › el evento › **Formulario**. Salen debajo del nombre, el correo y el teléfono, en el orden en que las pongas (con «Subir» y «Bajar» se cambia el orden).

## Los cuatro tipos

| Tipo | Cómo se responde | Ejemplo |
|---|---|---|
| Respuesta corta | Una línea, hasta 300 caracteres. | «¿Cuál es tu web o tu Instagram?» |
| Párrafo | Un cuadro de texto, hasta 2.000 caracteres. | «¿Qué quieres resolver en la llamada?» |
| Elegir una opción | Elegir una de la lista. | «¿Cuánto puedes invertir ahora en resolverlo?» |
| Marcar varias opciones | Marcar todas las que se quiera. | «¿Cómo nos has conocido?» |

## Lo que tiene cada pregunta

| Campo | Qué hace |
|---|---|
| Pregunta | El texto que se lee. |
| Ayuda (opcional) | Una línea más pequeña debajo, para aclarar qué se busca. |
| Opciones | En las de elegir, al menos dos. |
| Añadir «Otro» con campo para escribir | Suma la opción «Otro» y, al elegirla, un campo para escribir cuál. Se guarda como «Otro: lo que escribió». |
| Obligatoria | Sin responderla no se puede confirmar. |

## Dónde salen las respuestas

- En el panel, al abrir la reserva.
- En el correo a la persona del equipo (`{{respuestas}}`), una por línea: «¿Qué quieres resolver? Vender mi programa».
- En la descripción del evento de Google Calendar, para tenerlas a mano en la llamada.

## Cómo se comprueban

En la página y otra vez en el servidor, con las mismas reglas (`supabase/functions/_compartido/validar.ts`): solo valen las preguntas que existen, solo las opciones que existen (u «Otro: …» si la pregunta lo admite) y cada texto con su largo máximo. Si alguien manda respuestas a mano saltándose la página, el servidor las descarta igual.

## Cambiar preguntas con reservas hechas

Las respuestas se guardan con el id de cada pregunta. Si cambias el texto de una pregunta, las reservas de antes salen con el texto nuevo. Si borras una pregunta, sus respuestas siguen en la base pero dejan de salir en el panel y en los correos. Para preguntar algo distinto, crea una pregunta nueva en lugar de reescribir la de antes.

## Preguntas para cualificar

Una pregunta de «Elegir una opción» obligatoria sobre lo que la persona puede invertir sirve para que la persona del equipo llegue a la llamada sabiéndolo. La agenda no rechaza a nadie por su respuesta: si quieres que una respuesta lleve a otro sitio (por ejemplo, a un producto más pequeño), pon esa pregunta antes, en tu web, y manda a cada persona al evento que le toca.
