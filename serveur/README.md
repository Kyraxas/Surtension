# Serveur des parties partagées de Surtension

Ce petit serveur garde les fermes partagées en ligne, dit qui est en train de jouer et relaie la coop. Il tourne sur l'offre gratuite de Cloudflare Workers.

## L'installer

[![Installer sur Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Kyraxas/Surtension/tree/main/serveur)

1. Clique sur le bouton et connecte-toi à Cloudflare.
2. Garde les réglages proposés, puis valide.
3. À la fin, Cloudflare affiche une adresse qui finit par `workers.dev`. C'est elle que le jeu utilise.

## Ce qui est gardé

- Les dernières sauvegardes de chaque ferme, son nom et les pseudos de ses membres.
- Rien n'est public : il faut le code secret de la ferme pour devenir membre, puis chaque PC a sa propre clé. Le créateur peut fermer la porte et retirer quelqu'un.
- Une ferme que personne n'ouvre pendant 400 jours est effacée.
