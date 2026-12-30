// Troubleshooting script for Nexus Dashboard
const http = require('http');
const https = require('https');
const fs = require('fs');

console.log('=== Nexus Dashboard Troubleshooting ===');

// Check if required files exist
const requiredFiles = [
  'server/index.mjs',
  'src/main.tsx',
  'index.html',
  'package.json'
];

console.log('\n1. Checking required files:');
requiredFiles.forEach(file => {
  try {
    fs.accessSync(file, fs.constants.F_OK);
    console.log(`✓ ${file} exists`);
  } catch (err) {
    console.log(`✗ ${file} missing`);
  }
});

// Test backend API endpoint
console.log('\n2. Testing backend API:');
const healthRequest = http.request({
  hostname: 'localhost',
  port: 3001,
  path: '/health',
  method: 'GET',
  headers: {
    'Content-Type': 'application/json'
  }
}, (res) => {
  console.log(`Health check status: ${res.statusCode}`);
  
  let data = '';
  res.on('data', (chunk) => {
    data += chunk;
  });
  
  res.on('end', () => {
    console.log('Health response:', JSON.parse(data));
    console.log('\n3. Backend API is working correctly!');
  });
});

healthRequest.on('error', (err) => {
  console.log('Error connecting to backend API:', err.message);
});

healthRequest.end();

console.log('\n4. Checking frontend server:');
console.log('Run "npm run dev" to start the frontend development server');
console.log('Frontend should be available at http://localhost:5173');

console.log('\n=== Troubleshooting Guide ===');
console.log('If you see a blank screen:');
console.log('1. Ensure both backend (port 3001) and frontend (port 5173) servers are running');
console.log('2. Check browser console for JavaScript errors (F12 developer tools)');
console.log('3. Verify API endpoints are accessible at http://localhost:3001/health');
console.log('4. Make sure Open WebUI is running at http://127.0.0.1:3000 if using AI features');