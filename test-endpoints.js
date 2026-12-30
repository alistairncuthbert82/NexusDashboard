// Test script to verify our new endpoints work correctly

const fetch = require('node-fetch');

async function testEndpoints() {
  console.log("Testing new PIXEL Image Studio endpoints...");
  
  // Test POST /api/images/generate endpoint
  try {
    console.log("\n1. Testing POST /api/images/generate...");
    
    const response = await fetch('http://localhost:3001/api/images/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        prompt: "a futuristic cityscape at sunset",
        width: 512,
        height: 512
      })
    });
    
    console.log("Status:", response.status);
    if (response.ok) {
      console.log("✓ POST endpoint works correctly");
      const contentType = response.headers.get('content-type');
      console.log("Content-Type:", contentType);
    } else {
      console.log("✗ POST endpoint failed with status:", response.status);
      const errorText = await response.text();
      console.log("Error details:", errorText);
    }
  } catch (error) {
    console.error("Error testing POST endpoint:", error.message);
  }
  
  // Test GET /api/images/:id endpoint structure
  try {
    console.log("\n2. Testing GET /api/images/:id structure...");
    
    const response = await fetch('http://localhost:3001/api/images/test-id', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      }
    });
    
    console.log("Status:", response.status);
    if (response.ok) {
      console.log("✓ GET endpoint structure works correctly");
    } else {
      console.log("Expected to fail with invalid ID, but got status:", response.status);
    }
  } catch (error) {
    console.error("Error testing GET endpoint:", error.message);
  }
  
  console.log("\nEndpoint test completed.");
}

testEndpoints();