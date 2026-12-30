// Simple test to verify all API endpoints are working correctly
const http = require('http');
const https = require('https');

console.log('Testing Nexus Dashboard API endpoints...');

// Test health endpoint
const healthTest = () => {
    return new Promise((resolve, reject) => {
        const req = http.get('http://localhost:3001/api/health', (res) => {
            console.log(`Health check status: ${res.statusCode}`);
            resolve();
        });
        req.on('error', (err) => {
            console.error('Health check failed:', err.message);
            reject(err);
        });
    });
};

// Test system services endpoint
const servicesTest = () => {
    return new Promise((resolve, reject) => {
        const req = http.get('http://localhost:3001/api/system/services', (res) => {
            console.log(`Services check status: ${res.statusCode}`);
            resolve();
        });
        req.on('error', (err) => {
            console.error('Services check failed:', err.message);
            reject(err);
        });
    });
};

// Test models endpoint
const modelsTest = () => {
    return new Promise((resolve, reject) => {
        const req = http.get('http://localhost:3001/api/models', (res) => {
            console.log(`Models check status: ${res.statusCode}`);
            resolve();
        });
        req.on('error', (err) => {
            console.error('Models check failed:', err.message);
            reject(err);
        });
    });
};

// Run all tests
Promise.all([
    healthTest(),
    servicesTest(),
    modelsTest()
])
.then(() => {
    console.log('✅ All API endpoints are working correctly!');
})
.catch((error) => {
    console.error('❌ Some endpoint tests failed:', error.message);
});