#!/bin/bash
export ARCHIVE="obsidian-$(jq -r '.version' package.json).firefox.zip"
npm run build-icons
npm run build
cd dist/
zip -r ../$ARCHIVE ./ -x "node_modules/*" -x ".git/*"
