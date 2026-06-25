// Centralized Member Tracking Server
// Handles 50+ concurrent users without duplicate member displays

const express = require('express');
const cors = require('cors');
const XLSX = require('xlsx');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('.'));

// Global tracking for all users
let memberData = {};
let displayedMembers = new Map(); // Key: "condition_state", Value: Set of displayed member IDs
let memberPools = new Map(); // Key: "condition_state", Value: array of all member IDs
let userSessions = new Map(); // Track active user sessions

// Load Excel data on startup
function loadExcelData() {
    try {
        const excelFilePath = path.join(__dirname, 'data', 'member-data.xlsx');
        const workbook = XLSX.readFile(excelFilePath);
        
        memberData = {};
        workbook.SheetNames.forEach(sheetName => {
            const worksheet = workbook.Sheets[sheetName];
            const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
            memberData[sheetName] = jsonData;
        });
        
        console.log(`✅ Excel data loaded - ${Object.keys(memberData).length} sheets`);
        initializeMemberPools();
        
    } catch (error) {
        console.error('❌ Error loading Excel file:', error.message);
        loadSampleData();
    }
}

function loadSampleData() {
    memberData = {
        'Medicare Primary': [
            ['Member ID', 'First Name', 'Last Name', 'Address', 'City', 'State', 'ZIP', 'DOB', 'Gender'],
            ['MP001', 'John', 'Smith', '123 Main St', 'Portland', 'ME', '04101', '1955-05-30', 'M'],
            ['MP002', 'Mary', 'Johnson', '456 Oak Ave', 'Bangor', 'ME', '04401', '1948-12-05', 'F'],
            ['MP003', 'Robert', 'Williams', '789 Pine Rd', 'Albany', 'NY', '12201', '1952-09-15', 'M'],
            ['MP004', 'Helen', 'Davis', '321 Elm St', 'Syracuse', 'NY', '13201', '1945-03-12', 'F'],
            ['MP005', 'Frank', 'Miller', '654 Maple Dr', 'Manchester', 'NH', '03101', '1950-07-20', 'M']
        ],
        'No OPL': [
            ['Member ID', 'First Name', 'Last Name', 'Address', 'City', 'State', 'ZIP', 'DOB', 'Gender'],
            ['NP001', 'Sarah', 'Brown', '147 Cedar Ln', 'Hartford', 'CT', '06101', '1985-01-15', 'F'],
            ['NP002', 'Michael', 'Wilson', '258 Birch Way', 'New Haven', 'CT', '06511', '1990-03-22', 'M'],
            ['NP003', 'Lisa', 'Garcia', '369 Spruce St', 'Bridgeport', 'CT', '06601', '1978-07-10', 'F']
        ],
        'OI Primary': [
            ['Member ID', 'First Name', 'Last Name', 'Address', 'City', 'State', 'ZIP', 'DOB', 'Gender'],
            ['OI001', 'David', 'Martinez', '741 Ash Dr', 'Buffalo', 'NY', '14201', '1992-09-18', 'M'],
            ['OI002', 'Jennifer', 'Anderson', '852 Willow Ave', 'Rochester', 'NY', '14601', '1988-11-25', 'F']
        ]
    };
    
    console.log('📊 Using sample data for demonstration');
    initializeMemberPools();
}

function initializeMemberPools() {
    memberPools.clear();
    displayedMembers.clear();
    
    // Initialize pools for each condition-state combination
    Object.keys(memberData).forEach(sheetName => {
        const sheetData = memberData[sheetName];
        if (sheetData.length < 2) return;
        
        const headers = sheetData[0];
        const rows = sheetData.slice(1);
        
        // Find state column
        const stateColumnIndex = headers.findIndex(header => 
            header && header.toString().toLowerCase().includes('state')
        );
        
        if (stateColumnIndex === -1) {
            // No state column - create pool for all states
            const poolKey = `${sheetName}_ALL`;
            memberPools.set(poolKey, Array.from({length: rows.length}, (_, i) => i));
            displayedMembers.set(poolKey, new Set());
        } else {
            // Group by state
            const stateGroups = {};
            rows.forEach((row, index) => {
                const state = row[stateColumnIndex];
                if (state) {
                    const stateKey = state.toString().toUpperCase();
                    if (!stateGroups[stateKey]) {
                        stateGroups[stateKey] = [];
                    }
                    stateGroups[stateKey].push(index);
                }
            });
            
            // Create pools for each state
            Object.keys(stateGroups).forEach(state => {
                const poolKey = `${sheetName}_${state}`;
                memberPools.set(poolKey, stateGroups[state]);
                displayedMembers.set(poolKey, new Set());
            });
        }
    });
    
    console.log(`🎯 Initialized ${memberPools.size} member pools`);
    memberPools.forEach((pool, key) => {
        console.log(`   ${key}: ${pool.length} members`);
    });
}

// API Routes

// Get next random member (centrally coordinated)
app.post('/api/get-next-member', (req, res) => {
    try {
        const { condition, state, sessionId } = req.body;
        
        if (!condition || !state || !sessionId) {
            return res.status(400).json({ 
                error: 'Missing required parameters: condition, state, sessionId' 
            });
        }
        
        // Register user session
        userSessions.set(sessionId, { 
            lastAccess: new Date(), 
            condition, 
            state 
        });
        
        // Find matching sheet
        const sheetName = Object.keys(memberData).find(name => 
            name.toLowerCase().includes(condition.toLowerCase().replace(' ', '')) ||
            name.toLowerCase() === condition.toLowerCase()
        );
        
        if (!sheetName) {
            return res.status(404).json({ 
                error: `No data sheet found for condition: ${condition}` 
            });
        }
        
        // Get pool key
        const poolKey = `${sheetName}_${state}`;
        const fallbackPoolKey = `${sheetName}_ALL`;
        
        let pool = memberPools.get(poolKey) || memberPools.get(fallbackPoolKey);
        let displayedSet = displayedMembers.get(poolKey) || displayedMembers.get(fallbackPoolKey);
        
        if (!pool || !displayedSet) {
            return res.status(404).json({ 
                error: `No member pool found for ${condition} in ${state}` 
            });
        }
        
        // Get available members
        const availableMembers = pool.filter(id => !displayedSet.has(id));
        
        // If all members shown, reset the pool
        if (availableMembers.length === 0) {
            displayedSet.clear();
            availableMembers.push(...pool);
            console.log(`🔄 Reset pool for ${poolKey} - all members shown`);
        }
        
        // Select random member
        const randomIndex = Math.floor(Math.random() * availableMembers.length);
        const selectedMemberId = availableMembers[randomIndex];
        
        // Mark as displayed globally
        displayedSet.add(selectedMemberId);
        
        // Get member data
        const sheetData = memberData[sheetName];
        const headers = sheetData[0];
        const memberRow = sheetData[selectedMemberId + 1]; // +1 because headers are at index 0
        
        const memberObject = {};
        headers.forEach((header, index) => {
            if (header) {
                memberObject[header] = memberRow[index] || '';
            }
        });
        
        // Calculate remaining members
        const remainingCount = pool.length - displayedSet.size;
        const totalCount = pool.length;
        const displayedCount = displayedSet.size;
        
        console.log(`👤 User ${sessionId}: Served member ${selectedMemberId} from ${poolKey} (${displayedCount}/${totalCount}, ${remainingCount} remaining)`);
        
        res.json({
            success: true,
            member: memberObject,
            memberId: selectedMemberId,
            stats: {
                displayed: displayedCount,
                total: totalCount,
                remaining: remainingCount,
                poolKey: poolKey
            },
            sheetName: sheetName
        });
        
    } catch (error) {
        console.error('Error getting next member:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Get system statistics
app.get('/api/stats', (req, res) => {
    const stats = {
        totalPools: memberPools.size,
        activeUsers: userSessions.size,
        pools: {}
    };
    
    memberPools.forEach((pool, key) => {
        const displayedSet = displayedMembers.get(key) || new Set();
        stats.pools[key] = {
            total: pool.length,
            displayed: displayedSet.size,
            remaining: pool.length - displayedSet.size
        };
    });
    
    res.json(stats);
});

// Reset all pools (admin function)
app.post('/api/reset-all', (req, res) => {
    displayedMembers.forEach(set => set.clear());
    console.log('🔄 All member pools reset by admin');
    res.json({ success: true, message: 'All pools reset' });
});

// Clean up inactive sessions
setInterval(() => {
    const now = new Date();
    const timeout = 30 * 60 * 1000; // 30 minutes
    
    userSessions.forEach((session, sessionId) => {
        if (now - session.lastAccess > timeout) {
            userSessions.delete(sessionId);
            console.log(`🧹 Cleaned up inactive session: ${sessionId}`);
        }
    });
}, 5 * 60 * 1000); // Check every 5 minutes

// Serve the HTML file
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'member-data-centralized.html'));
});

// Health check
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'OK', 
        timestamp: new Date().toISOString(),
        activeUsers: userSessions.size,
        totalPools: memberPools.size
    });
});

// Load data and start server
loadExcelData();

app.listen(PORT, () => {
    console.log(`🚀 Centralized Member Server running on http://localhost:${PORT}`);
    console.log(`📊 Supports 50+ concurrent users with no duplicate displays`);
    console.log(`🎯 API Endpoints:`);
    console.log(`   POST /api/get-next-member - Get next random member`);
    console.log(`   GET /api/stats - View system statistics`);
    console.log(`   POST /api/reset-all - Reset all pools (admin)`);
});

module.exports = app;
