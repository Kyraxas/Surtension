# Serveur des parties partagées de Surtension

Ce petit serveur garde les fermes partagées en ligne, dit qui est en train de jouer et relaie la coop. Il tourne sur l'offre gratuite de Cloudflare Workers.

## L'installer

Le dépôt est relié à Cloudflare : chaque changement de la branche `main` réinstalle le serveur tout seul, d'après `wrangler.jsonc`.

## Ce qui est gardé

- Les dernières sauvegardes de chaque ferme, son nom et les pseudos de ses membres.
- Rien n'est public : il faut le code secret de la ferme pour devenir membre, puis chaque PC a sa propre clé. Le créateur peut fermer la porte et retirer quelqu'un.
- Une ferme que personne n'ouvre pendant 400 jours est effacée.
