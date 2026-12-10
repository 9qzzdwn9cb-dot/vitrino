#!/usr/bin/env bash
# Ancien nom, conservé pour les habitudes et anciens documents : ne déploie que le site-template.
# Utiliser deploy.sh (API, QG, site).
exec "$(dirname "$0")/deploy.sh" site "$@"
