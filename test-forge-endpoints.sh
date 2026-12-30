#!/bin/bash

echo "Testing FORGE Development Studio API endpoints..."

echo "1. Testing /api/forge/projects endpoint..."
curl -X GET http://localhost:3001/api/forge/projects

echo -e "\n2. Testing /api/forge/project-files endpoint..."
curl -X GET "http://localhost:3001/api/forge/project-files?projectPath=."

echo -e "\n3. Testing /api/forge/file endpoint..."
curl -X GET "http://localhost:3001/api/forge/file?filePath=package.json"

echo -e "\nAll endpoints tested!"