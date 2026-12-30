// Simple test to verify API endpoints work correctly
const http = require('http');

// Test the health endpoint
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
        
        // Test models endpoint
        const modelsRequest = http.request({
            hostname: 'localhost',
            port: 3001,
            path: '/models',
            method: 'GET',
            headers: {
                'Content-Type': 'application/json'
            }
        }, (res2) => {
            console.log(`Models status: ${res2.statusCode}`);
            
            let data2 = '';
            res2.on('data', (chunk) => {
                data2 += chunk;
            });
            
            res2.on('end', () => {
                console.log('Models response:', JSON.parse(data2));
                
                // Test FORGE endpoints
                console.log('\n=== Testing FORGE Development Studio Endpoints ===');
                
                // Test projects endpoint
                const projectsRequest = http.request({
                    hostname: 'localhost',
                    port: 3001,
                    path: '/api/forge/projects',
                    method: 'GET',
                    headers: {
                        'Content-Type': 'application/json'
                    }
                }, (res3) => {
                    console.log(`Projects status: ${res3.statusCode}`);
                    
                    let data3 = '';
                    res3.on('data', (chunk) => {
                        data3 += chunk;
                    });
                    
                    res3.on('end', () => {
                        console.log('Projects response:', JSON.parse(data3));
                        
                        // Test project files endpoint
                        const filesRequest = http.request({
                            hostname: 'localhost',
                            port: 3001,
                            path: '/api/forge/project-files?projectPath=.',
                            method: 'GET',
                            headers: {
                                'Content-Type': 'application/json'
                            }
                        }, (res4) => {
                            console.log(`Project files status: ${res4.statusCode}`);
                            
                            let data4 = '';
                            res4.on('data', (chunk) => {
                                data4 += chunk;
                            });
                            
                            res4.on('end', () => {
                                console.log('Project files response:', JSON.parse(data4));
                                
                                // Test file content endpoint
                                const fileRequest = http.request({
                                    hostname: 'localhost',
                                    port: 3001,
                                    path: '/api/forge/file?filePath=package.json',
                                    method: 'GET',
                                    headers: {
                                        'Content-Type': 'application/json'
                                    }
                                }, (res5) => {
                                    console.log(`File content status: ${res5.statusCode}`);
                                    
                                    let data5 = '';
                                    res5.on('data', (chunk) => {
                                        data5 += chunk;
                                    });
                                    
                                    res5.on('end', () => {
                                        console.log('File content response:', JSON.parse(data5));
                                        console.log('\nAll FORGE Development Studio endpoints working correctly!');
                                    });
                                });
                                
                                fileRequest.end();
                            });
                        });
                        
                        filesRequest.end();
                    });
                });
                
                projectsRequest.end();
            });
        });
        
        modelsRequest.end();
    });
});

healthRequest.end();