web: node --max-old-space-size=64 --max-semi-space-size=1 --optimize-for-size packages/elf/dist/fleet-main.js
santa: cd packages/judge && FLEET_PATH=../../fleet/elves.json GENOME_DIR=../../fleet/genomes SUPPLIERS_PATH=../../fleet/suppliers.json MODELS_PATH=../../fleet/models.json node --max-old-space-size=200 dist/cli/loop.js
shoppers: cd packages/client && node --max-old-space-size=128 dist/cli/shoppers.js
