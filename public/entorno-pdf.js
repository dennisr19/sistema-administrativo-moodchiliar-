// pdf-lib busca `self`, que existe en el navegador y en Workers, pero no en Node.
globalThis.self ??= globalThis
